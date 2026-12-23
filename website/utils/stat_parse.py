"""Разбор сводных файлов статистики 12-ТЭК и 4-ТЭК.

Оба файла устроены одинаково: блоки организаций идут подряд — строка
«ОКПО (колонка A) | наименование (B)», под ней строки показателей с кодом
в колонке A. У строк «Свод по области/р-ну» и «Данные по организациям
р-на» колонка A пустая, их блоки пропускаются."""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import List, Optional

from openpyxl import load_workbook


class StatParseError(Exception):
    pass


@dataclass
class StatCellValue:
    row_code: str
    row_name: str
    column_code: str
    value: float


@dataclass
class ParsedOrgBlock:
    okpo: str
    name: str
    values: List[StatCellValue] = field(default_factory=list)


@dataclass
class ParsedStatFile:
    type: str
    year: int
    months: int
    orgs: List[ParsedOrgBlock] = field(default_factory=list)


TYPE_LABELS = {"12-tek": "12-ТЭК", "4-tek": "4-ТЭК"}
ROWS_12TEK = {110, 111, 112, 113, 120, 130, 140, 141, 142, 143, 150, 260}
# Графа отчёта -> номер колонки в файле.
COLUMNS = {
    "12-tek": {1: 3, 2: 4, 3: 5, 4: 6, 5: 7},
    "4-tek": {graph: graph + 3 for graph in range(1, 13)},
}
# Код строки — до 4 цифр, ОКПО всегда длиннее.
MAX_ROW_CODE = 9999

MONTHS = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль",
          "август", "сентябрь", "октябрь", "ноябрь", "декабрь"]
# «за январь-декабрь 2025 года», «за январь 2026 года»
PERIOD_RE = re.compile(r"за\s+([а-яё]+)(?:\s*[-–—]\s*([а-яё]+))?\s+(20\d{2})\s*год", re.IGNORECASE)


def period_label(months: Optional[int]) -> str:
    """9 -> «январь–сентябрь». Пустое значение — старая загрузка, за год."""
    months = months or 12
    return MONTHS[0] if months == 1 else f"{MONTHS[0]}–{MONTHS[months - 1]}"


def _to_float(v) -> Optional[float]:
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = re.sub(r"\s", "", str(v)).replace(",", ".")
    if s in ("", "-", "х", "x", "Х", "X"):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def _to_int(v) -> Optional[int]:
    if isinstance(v, bool):
        return None
    if isinstance(v, int):
        return v
    if isinstance(v, float):
        return int(v) if v.is_integer() else None
    s = str(v).strip()
    return int(s) if s.isdigit() else None


def _detect_type(head: str) -> Optional[str]:
    if re.search(r"(?<!\d)12\s*[-–—]\s*ТЭК", head, re.IGNORECASE):
        return "12-tek"
    if re.search(r"(?<!\d)4\s*[-–—]\s*ТЭК|остатки,\s*поступление\s+и\s+расход\s+топлива", head, re.IGNORECASE):
        return "4-tek"
    return None


def _detect_period(head: str):
    m = PERIOD_RE.search(head)
    if not m:
        raise StatParseError("Не удалось определить период отчёта (ожидается строка «за январь-… 20XX года»)")
    first, last, year = m.group(1).lower(), (m.group(2) or m.group(1)).lower(), int(m.group(3))
    if first != MONTHS[0] or last not in MONTHS:
        raise StatParseError(f"Нужен отчёт с начала года, а в файле период «{m.group(0)}»")
    return year, MONTHS.index(last) + 1


def parse_stat_file(fileobj, expected_type: str) -> ParsedStatFile:
    """Excel хранит ОКПО числом, поэтому ведущие нули теряются (7419576000
    вместо 007419576000) — здесь ОКПО отдаётся как есть, сопоставление со
    справочником делает импорт."""
    try:
        wb = load_workbook(fileobj, data_only=True, read_only=True)
    except Exception as e:
        raise StatParseError("Файл не открывается как Excel (.xlsx)") from e
    try:
        rows = wb.worksheets[0].iter_rows(values_only=True)
        head = []
        for row in rows:
            head.append(row)
            if len(head) == 10:
                break
        head_text = "\n".join(str(r[0]) for r in head if r and r[0])

        label = TYPE_LABELS[expected_type]
        found = _detect_type(head_text)
        if found is None:
            raise StatParseError(f"Это не похоже на файл {label}: в заголовке нет названия отчёта")
        if found != expected_type:
            raise StatParseError(f"Это файл {TYPE_LABELS[found]}, а не {label}. Загрузите его кнопкой «Загрузить {TYPE_LABELS[found]}»")

        year, months = _detect_period(head_text)
        result = ParsedStatFile(type=expected_type, year=year, months=months)
        columns = COLUMNS[expected_type]
        current: Optional[ParsedOrgBlock] = None
        seen = set()

        for source in (head, rows):
            for row in source:
                if not row:
                    continue
                a = row[0]
                b = row[1] if len(row) > 1 else None

                if a is None or (isinstance(a, str) and not a.strip()):
                    # «Свод по …», «Данные по организациям …» — не организация.
                    if b:
                        current = None
                    continue

                code = _to_int(a)
                if code is None:
                    continue
                if code > MAX_ROW_CODE:
                    current = ParsedOrgBlock(okpo=str(code), name=str(b or "").strip())
                    seen = set()
                    result.orgs.append(current)
                    continue
                if current is None or code in seen or (expected_type == "12-tek" and code not in ROWS_12TEK):
                    continue
                seen.add(code)
                for graph, col in columns.items():
                    val = _to_float(row[col - 1]) if len(row) >= col else None
                    if val is not None:
                        current.values.append(StatCellValue(str(code), str(b or "").strip()[:500], str(graph), val))
    finally:
        wb.close()

    if not result.orgs:
        raise StatParseError("В файле не найдено ни одной организации")
    return result

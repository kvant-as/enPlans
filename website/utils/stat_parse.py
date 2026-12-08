from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import List, Optional, Tuple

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
class ParsedStatPlan:
    type: str
    year: int
    org_name_in_file: str
    okpo_from_filename: Optional[str]
    source_filename: str
    values: List[StatCellValue] = field(default_factory=list)


# FILENAME_RE = re.compile(r"^(?P<okpo>\d{6,12})_(?P<year>\d{4})_(?P<form>4|12)\.xlsx?$", re.IGNORECASE)
FILENAME_RE = re.compile(r"^(?P<okpo>\d+)_.*$", re.IGNORECASE)
YEAR_RE = re.compile(r"_(?P<year>20\d{2})_", re.IGNORECASE)

PERIOD_RE = re.compile(
    r"за\s+(?P<period>[A-Za-zА-Яа-яЁё\-]+(?:\s*-\s*[A-Za-zА-Яа-яЁё]+)?)\s+(?P<year>20\d{2})\s*год",
    re.IGNORECASE,
)

ROWS_12TEK = {110, 111, 112, 113, 120, 130, 140, 141, 142, 143, 150, 260}

COLS_12TEK_YTD = {1: 3, 2: 4, 3: 5, 4: 6, 5: 7}


def _col_4tek(graph: int) -> int:
    return graph + 3


def _first_n_rows_text(ws, n: int = 10) -> str:
    chunks = []
    for r in range(1, n + 1):
        v = ws.cell(row=r, column=1).value
        if v:
            chunks.append(str(v))
    return "\n".join(chunks)


def extract_okpo_from_filename(filename: str) -> Optional[str]:
    m = FILENAME_RE.match(filename)
    return m.group("okpo") if m else None


def extract_year_from_filename(filename: str) -> Optional[int]:
    m = YEAR_RE.search(filename)
    return int(m.group("year")) if m else None


def detect_report_type(ws) -> str:
    head = _first_n_rows_text(ws, 10)
    if re.search(r"4\s*-\s*ТЭК", head, re.IGNORECASE):
        return "4-tek"
    if re.search(r"12\s*-\s*ТЭК", head, re.IGNORECASE):
        return "12-tek"
    raise StatParseError(
        'Не удалось определить тип отчёта по содержимому файла '
        '(в первых строках не найдено "12-ТЭК" или "4-ТЭК")'
    )


def _to_float(v) -> Optional[float]:
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip().replace(",", ".").replace("\xa0", "")
    if s in ("", "-", "х", "x", "Х", "X"):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def parse_12tek(ws) -> List[StatCellValue]:
    values: List[StatCellValue] = []
    for row in ws.iter_rows():
        code_cell = row[0].value
        if not isinstance(code_cell, (int, float)):
            continue
        code_int = int(code_cell)
        if code_int not in ROWS_12TEK:
            continue

        r = row[0].row
        row_code = str(code_int)
        row_name = ws.cell(row=r, column=2).value or ""

        for graph, col in COLS_12TEK_YTD.items():
            val = _to_float(ws.cell(row=r, column=col).value)
            if val is not None:
                values.append(StatCellValue(row_code, row_name, str(graph), val))

    return values


def parse_4tek(ws) -> List[StatCellValue]:
    values: List[StatCellValue] = []
    for row in ws.iter_rows():
        code_cell = row[0].value
        if not isinstance(code_cell, (int, float)):
            continue

        r = row[0].row
        row_code = str(int(code_cell))
        row_name = ws.cell(row=r, column=2).value or ""

        for graph in range(1, 13):
            col = _col_4tek(graph)
            val = _to_float(ws.cell(row=r, column=col).value)
            if val is not None:
                values.append(StatCellValue(row_code, row_name, str(graph), val))

    return values


@dataclass
class ParsedOrgBlock:
    """Данные одной организации из сводного файла 12-ТЭК."""
    okpo: str
    name: str
    values: List[StatCellValue] = field(default_factory=list)


@dataclass
class ParsedStat12Multi:
    year: int
    period: str
    orgs: List[ParsedOrgBlock] = field(default_factory=list)


# «за январь-декабрь 2025 года» — во второй строке сводного файла.
MULTI_PERIOD_RE = re.compile(
    r"за\s+(?P<period>[А-Яа-яЁё\- ]+?)\s+(?P<year>20\d{2})\s*год",
    re.IGNORECASE,
)


def parse_12tek_multi(fileobj) -> ParsedStat12Multi:
    """Сводный файл 12-ТЭК (например, по области), где идут подряд блоки
    организаций: строка-заголовок «ОКПО (колонка A) | наименование (B)»,
    под ней строки 110…260. Строки «Свод по области/р-ну» и «Данные по
    организациям р-на» в колонке A пусты — их блоки пропускаются.

    Excel хранит ОКПО числом, поэтому ведущие нули теряются
    (7419576000 вместо 007419576000) — здесь ОКПО отдаётся как есть,
    сопоставление со справочником делает импорт."""
    wb = load_workbook(fileobj, data_only=True, read_only=True)
    try:
        ws = wb.worksheets[0]
        rows = ws.iter_rows(values_only=True)

        head = []
        for _ in range(10):
            row = next(rows, None)
            if row is None:
                break
            head.append(row)
        head_text = "\n".join(str(r[0]) for r in head if r and r[0])

        if not re.search(r"12\s*-\s*ТЭК", head_text, re.IGNORECASE):
            raise StatParseError('Это не файл 12-ТЭК: в заголовке не найдено "12-ТЭК"')
        m = MULTI_PERIOD_RE.search(head_text)
        if not m:
            raise StatParseError('Не удалось определить год отчёта (ожидается строка «за … 20XX года»)')

        result = ParsedStat12Multi(year=int(m.group("year")), period=m.group("period").strip())
        current: Optional[ParsedOrgBlock] = None

        for row in _chain_rows(head, rows):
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

            if code in ROWS_12TEK:
                if current is None:
                    continue
                row_name = str(b or "").strip()
                for graph, col in COLS_12TEK_YTD.items():
                    val = _to_float(row[col - 1]) if len(row) >= col else None
                    if val is not None:
                        current.values.append(StatCellValue(str(code), row_name, str(graph), val))
            else:
                current = ParsedOrgBlock(okpo=str(code), name=str(b or "").strip())
                result.orgs.append(current)
    finally:
        wb.close()

    if not result.orgs:
        raise StatParseError("В файле не найдено ни одной организации")
    return result


def _chain_rows(head, rest):
    yield from head
    yield from rest


def _to_int(v) -> Optional[int]:
    if isinstance(v, bool):
        return None
    if isinstance(v, int):
        return v
    if isinstance(v, float):
        return int(v) if v.is_integer() else None
    s = str(v).strip()
    return int(s) if s.isdigit() else None


def parse_stat_file(file_path: str, filename: Optional[str] = None) -> ParsedStatPlan:
    filename = filename or file_path.rsplit("/", 1)[-1]

    wb = load_workbook(file_path, data_only=True)
    ws = wb[wb.sheetnames[0]]

    report_type = detect_report_type(ws)
    org_name = ""

    okpo = extract_okpo_from_filename(filename)
    year = extract_year_from_filename(filename) or 0

    if report_type == "12-tek":
        values = parse_12tek(ws)
    else:
        values = parse_4tek(ws)

    if not values:
        raise StatParseError("В файле не найдено ни одной распознанной строки данных")

    return ParsedStatPlan(
        type=report_type,
        year=year,
        org_name_in_file=org_name,
        okpo_from_filename=okpo,
        source_filename=filename,
        values=values,
    )
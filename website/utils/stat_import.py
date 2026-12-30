"""Загрузка сводных файлов 12-ТЭК и 4-ТЭК в таблицы статистики."""
from __future__ import annotations

from collections import defaultdict
from typing import Optional

from common_models import current_utc_time
from website.models import Organization, StatPlan, StatPlanValue
from website.utils.stat_parse import parse_stat_file


def _okpo_key(okpo) -> str:
    """Excel и часть справочника теряют ведущие нули — сравниваем без них."""
    return str(okpo).strip().lstrip("0")


def import_stat_file(fileobj, report_type: str, db, uploaded_by_id: Optional[int] = None) -> dict:
    """Организации ищутся в справочнике по ОКПО. Если записей с одним ОКПО
    несколько, отчёт получает каждая: план может быть заведён на любую.
    Отчёт за меньший период не заменяет уже загруженный за больший (файл за
    январь–сентябрь не затрёт годовой). Всё сохраняется одной транзакцией."""
    parsed = parse_stat_file(fileobj, report_type)

    by_okpo = defaultdict(list)
    for org_id, okpo in db.session.query(Organization.id, Organization.okpo).filter(Organization.okpo.isnot(None)):
        if _okpo_key(okpo):
            by_okpo[_okpo_key(okpo)].append(org_id)

    result = {"year": parsed.year, "months": parsed.months,
              "imported": [], "not_found": [], "empty": [], "kept": []}
    reports = {r.organization_id: r for r in StatPlan.query.filter_by(type=report_type, year=parsed.year)}
    now = current_utc_time()
    to_save, seen = [], set()

    for block in parsed.orgs:
        org_ids = by_okpo.get(_okpo_key(block.okpo))
        if not org_ids:
            result["not_found"].append((block.okpo.zfill(12), block.name))
            continue
        if not block.values:
            result["empty"].append(block.name)
            continue
        fresh = [i for i in org_ids if i not in seen
                 and not (i in reports and (reports[i].months or 12) > parsed.months)]
        if not fresh:
            result["kept"].append(block.name)
            continue
        seen.update(fresh)
        to_save += [(i, block.values) for i in fresh]
        result["imported"].append(block.name)

    try:
        saved = []
        for org_id, values in to_save:
            report = reports.get(org_id)
            if report is None:
                report = StatPlan(organization_id=org_id, type=report_type, year=parsed.year)
                db.session.add(report)
            report.months = parsed.months
            report.uploaded_at = now
            report.uploaded_by_id = uploaded_by_id
            saved.append((report, values))
        db.session.flush()

        ids = [r.id for r, _ in saved]
        StatPlanValue.query.filter(StatPlanValue.stat_plan_id.in_(ids)).delete(synchronize_session=False)
        db.session.bulk_insert_mappings(StatPlanValue, [
            {"stat_plan_id": report.id, "row_code": v.row_code, "row_name": v.row_name,
             "column_code": v.column_code, "value": v.value}
            for report, values in saved for v in values
        ])
        db.session.commit()
    except Exception:
        db.session.rollback()
        raise
    return result

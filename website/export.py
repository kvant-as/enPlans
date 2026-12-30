import io
import os
import re
import textwrap
import zipfile
from pathlib import Path
from itertools import zip_longest
from flask import current_app
from .models import Direction, Indicator, Plan, Event, IndicatorUsage, Organization
from .utils.office_pdf import run_soffice
from .utils.plans import RETIRED_INDICATOR_CODE, get_display_tut, is_tut_unit, is_whole_unit, round_half_up, tut_decimals
from sqlalchemy.orm import sessionmaker, joinedload, selectinload

export_tasks = {}

def type_of_export(plan: Plan) -> str:
    if plan.org_id:
        for indicator_usage in plan.indicators_usage:
            if indicator_usage.indicator.code == '260' and indicator_usage.QYearCurrent is not None:
                try:
                    q_year_next = float(indicator_usage.QYearCurrent)
                    if q_year_next >= 25000:
                        return "org_large"
                    else:
                        return "org_small"
                except (ValueError, TypeError):
                    return "org_small"
        return "org_small"
    
    # if plan.ministry_id:
    #     return "ministry"
    
    # if plan.region_id:
    #     return "region"
    
    raise ValueError("Error for read type of plan")

def _archive_document(archive, folder, document, prefix):
    """Файл на диске выбираем по записи БД, исходное имя используем только внутри ZIP."""
    root = Path(current_app.config[folder]).resolve()
    source = root / document.filename
    if (source.name != document.filename or source.is_symlink()
            or source.resolve().parent != root or not source.is_file()):
        raise ValueError(f'Вложение №{document.id} недоступно. Архив не сформирован.')

    name = (document.original_name or document.filename).replace('\\', '/').split('/')[-1]
    name = re.sub(r'[<>:"|?*\x00-\x1f]', '_', name).strip(' .')
    # Идентификатор сохраняет одноимённые документы. Расширение берём с диска.
    stem = Path(name).stem[:80] or 'Документ'
    archive.write(source, f'{prefix}/{document.id} - {stem}{source.suffix}')


def _archive_plan(archive, plan, report, filename):
    folder = f'План {plan.year} - {plan.id}'
    archive.writestr(f'{folder}/{filename}', report.getvalue())
    archive.mkdir(f'{folder}/Документы/')
    for document in plan.files:
        _archive_document(archive, 'PLAN_FILES_UPLOAD_FOLDER', document, f'{folder}/Документы')
    for event in plan.events:
        for document in event.teo_files:
            _archive_document(archive, 'TEO_UPLOAD_FOLDER', document,
                              f'{folder}/Документы/ТЭО/Мероприятие {event.id}')


def create_export_archive_async(export_format, task_id, user_id, plan_ids, app, *, include_documents=False):
    with app.app_context():
        from website import db
        Session = sessionmaker(bind=db.engine)
        session = Session()

        excel_app = None
        com_initialized = False

        try:
            export_tasks[task_id] = {
                'status': 'processing',
                'progress': 0,
                'format': export_format,
                'user_id': user_id
            }

            temp_dir = os.path.join(current_app.config.get('UPLOAD_FOLDER', '/tmp'), 'exports', task_id)
            os.makedirs(temp_dir, exist_ok=True)

            export_tasks[task_id]['progress'] = 10

            if export_format == "pdf":
                # Excel COM доступен только из того же потока, где был
                # вызван CoInitialize — create_export_archive_async целиком
                # выполняется в своём отдельном threading.Thread, так что
                # инициализация здесь корректна для всего дальнейшего цикла.
                # На Linux Excel нет — там PDF делает LibreOffice (xlsx_to_pdf).
                try:
                    import pythoncom
                    import win32com.client
                    pythoncom.CoInitialize()
                    com_initialized = True
                    excel_app = win32com.client.DispatchEx("Excel.Application")
                    excel_app.Visible = False
                    excel_app.DisplayAlerts = False
                except Exception as e:
                    current_app.logger.info(f'Excel недоступен, PDF формирует LibreOffice: {e}')

            total_plans = len(plan_ids)
            generated = []
            attachments = ()
            if include_documents:
                attachments = (selectinload(Plan.files), joinedload(Plan.events).selectinload(Event.teo_files))
            for idx, plan_id in enumerate(plan_ids):
                export_tasks[task_id].update(
                    progress=10 + int(idx / total_plans * 80), done=idx, total=total_plans)

                plan = session.query(Plan).options(
                    joinedload(Plan.indicators_usage).joinedload(IndicatorUsage.indicator).joinedload(Indicator.unit),
                    joinedload(Plan.events).joinedload(Event.direction).joinedload(Direction.unit),
                    joinedload(Plan.organization).joinedload(Organization.region),
                    *attachments,
                ).filter(Plan.id == plan_id).first()

                if not plan:
                    raise ValueError('Один из выбранных планов больше не доступен')

                if export_format == "xlsx":
                    file_stream, mime, filename = export_xlsx_single(plan)
                elif export_format == "xml":
                    file_stream, mime, filename = export_xml_single(plan)
                elif export_format == "pdf":
                    file_stream, mime, filename = export_pdf_single(plan, excel_app, temp_dir)
                else:
                    continue

                generated.append((file_stream, mime, filename, plan if include_documents else None))

            if not generated:
                raise ValueError('Не удалось сформировать ни одного файла — планы не найдены')

            if len(generated) == 1 and not include_documents:
                # Один файл — отдаём его как есть, без архивирования в zip.
                file_stream, mime, filename, _ = generated[0]
                file_path = os.path.join(temp_dir, filename)
                with open(file_path, 'wb') as f:
                    f.write(file_stream.getvalue())

                export_tasks[task_id]['file_path'] = file_path
                export_tasks[task_id]['filename'] = filename
                export_tasks[task_id]['mime'] = mime
                export_tasks[task_id]['is_archive'] = False
            else:
                zip_path = os.path.join(temp_dir, f'plans_export_{task_id}.zip')
                with zipfile.ZipFile(zip_path, 'w', zipfile.ZIP_DEFLATED) as zip_file:
                    for file_stream, mime, filename, plan in generated:
                        if include_documents:
                            _archive_plan(zip_file, plan, file_stream, filename)
                        else:
                            zip_file.writestr(filename, file_stream.getvalue())

                export_tasks[task_id]['file_path'] = zip_path
                export_tasks[task_id]['filename'] = f'plans_export_{task_id[:8]}.zip'
                export_tasks[task_id]['mime'] = 'application/zip'
                export_tasks[task_id]['is_archive'] = True

            export_tasks[task_id]['status'] = 'completed'
            export_tasks[task_id]['progress'] = 100

        except Exception as e:
            current_app.logger.error(f"Export error for task {task_id}: {str(e)}", exc_info=True)
            export_tasks[task_id] = {
                'status': 'error',
                'error': str(e),
                'format': export_format,
                'user_id': user_id
            }
        finally:
            session.close()
            if excel_app is not None:
                try:
                    excel_app.Quit()
                except Exception:
                    pass
            if com_initialized:
                import pythoncom
                pythoncom.CoUninitialize()

PERIOD_NAMES = {"0001": "Январь-Март", "0002": "Январь-Июнь", "0003": "Январь-Сентябрь", "0004": "Январь-Декабрь"}
PERIOD_CODES = set(PERIOD_NAMES)

# Графы частей 2 и 3, по которым считаются итоги.
EVENT_SUM_FIELDS = ('EffTut', 'EffRub', 'EffCurrYear', 'ObchVolumeFin', 'VolumeFinCurrentYear',
                    'BudgetState', 'BudgetRep', 'BudgetLoc', 'BudgetOther', 'MoneyOwn', 'MoneyLoan', 'MoneyOther')


def event_sum(events, field):
    return sum(getattr(event, field) or 0 for event in events)


def sorted_usages(plan):
    """Показатели в порядке бланка."""
    usages = (u for u in plan.indicators_usage if u.indicator.code != RETIRED_INDICATOR_CODE)
    return sorted(usages, key=lambda u: (
        (0, u.indicator.Group) if u.indicator.Group is not None else (1, float('-inf')),
        (0, u.indicator.RowN) if u.indicator.RowN is not None else (1, float('-inf')),
        u.id
    ))


def natural_values(usage):
    """Значения в единице показателя: ([год-2, год-1, год], знаков после запятой).

    В базе хранятся т у.т., натуральная величина — обратный пересчёт по
    коэффициенту своего года."""
    places = 0 if is_whole_unit(usage.indicator.unit.name) else 1
    return [
        round_half_up((stored or 0) / (usage.get_coeff_for_year(year) or 1), places)
        for stored, year in ((usage.QYearBeforePrev, 'before'), (usage.QYearPrev, 'prev'),
                             (usage.QYearCurrent, 'current'))
    ], places


def export_xml_single(plan: Plan):
    import xml.etree.ElementTree as ET

    def text_of(value):
        # Управляющие символы (из вставленного текста) в XML недопустимы.
        return '' if value is None else re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]', '', str(value))

    root = ET.Element('Plan', id=str(plan.id), year=str(plan.year))

    org = plan.organization
    org_el = ET.SubElement(root, 'Organization')
    ET.SubElement(org_el, 'FullName').text = text_of(org.full_name if org else None)
    ET.SubElement(org_el, 'OKPO').text = text_of(org.okpo if org else None)
    ET.SubElement(org_el, 'YNP').text = text_of(org.ynp if org else None)
    ET.SubElement(org_el, 'Region').text = text_of(org.region.name if org and org.region else None)

    status_el = ET.SubElement(root, 'Status')
    ET.SubElement(status_el, 'IsDraft').text = text_of(plan.is_draft)
    ET.SubElement(status_el, 'IsControl').text = text_of(plan.is_control)
    ET.SubElement(status_el, 'IsSigning').text = text_of(plan.pending_signer_user_id is not None)
    ET.SubElement(status_el, 'IsSent').text = text_of(plan.is_sent)
    ET.SubElement(status_el, 'IsApproved').text = text_of(plan.is_approved)
    ET.SubElement(status_el, 'IsError').text = text_of(plan.is_error)

    totals_el = ET.SubElement(root, 'Totals')
    ET.SubElement(totals_el, 'EnergySaving').text = text_of(plan.energy_saving)
    ET.SubElement(totals_el, 'ShareFuel').text = text_of(plan.share_fuel)
    ET.SubElement(totals_el, 'SavingFuel').text = text_of(plan.saving_fuel)
    ET.SubElement(totals_el, 'ShareEnergy').text = text_of(plan.share_energy)

    rates_el = ET.SubElement(root, 'Rates')
    ET.SubElement(rates_el, 'UsdRate').text = text_of(plan.usd_rate)
    # Пусто, если курс введён вручную.
    ET.SubElement(rates_el, 'UsdRateDate').text = text_of(plan.usd_rate_date)
    ET.SubElement(rates_el, 'CostPerToeUsd').text = text_of(plan.cost_per_toe_usd)

    # Числа те же, что в Excel: QYear* — в единице из атрибута unit,
    # QYear*Tut — в т у.т. (только если единица показателя другая).
    display_tut = get_display_tut(plan.indicators_usage)
    fields = ('QYearBeforePrev', 'QYearPrev', 'QYearCurrent')
    indicators_el = ET.SubElement(root, 'Indicators')
    for usage in sorted_usages(plan):
        indicator = usage.indicator
        unit_name = indicator.unit.name
        indicator_el = ET.SubElement(
            indicators_el, 'Indicator', code=text_of(indicator.code), unit=text_of(unit_name))
        ET.SubElement(indicator_el, 'Name').text = text_of(indicator.name)

        tut = display_tut[usage.id]
        if indicator.Group in (5, 6):
            # Экономия ТЭР считается только на год плана (в бланке — «x»).
            rows = [('', (None, None, tut[2]))]
        elif unit_name == '%' or is_tut_unit(unit_name):
            rows = [('', tut)]
        else:
            rows = [('', natural_values(usage)[0]), ('Tut', tut)]
        for suffix, values in rows:
            for field, value in zip(fields, values):
                ET.SubElement(indicator_el, field + suffix).text = text_of(value)
        if usage.note:
            ET.SubElement(indicator_el, 'Note').text = text_of(usage.note)

    def event_type(event):
        return 'increase' if event.is_increase else ('econom' if event.is_econom else '')

    def is_period(event):
        return bool(event.direction and event.direction.code in PERIOD_CODES)

    plan_events = sorted(plan.events, key=lambda e: (bool(e.is_increase), bool(e.is_corrected), e.id))

    events_el = ET.SubElement(root, 'Events')
    sections = {}
    for event in plan_events:
        if is_period(event):
            continue
        direction = event.direction
        part = {'econom': '2', 'increase': '3'}.get(event_type(event))
        section = f"{part}.{2 if event.is_corrected else 1}" if part else ''
        sections.setdefault(section, []).append(event)
        event_el = ET.SubElement(
            events_el, 'Event',
            number=str(len(sections[section])),
            code=text_of(event.display_code or (direction.code if direction else None)),
            type=event_type(event),
            section=section,
            unit=text_of(direction.unit.name if direction and direction.unit else None)
        )
        ET.SubElement(event_el, 'Name').text = text_of(event.name)
        ET.SubElement(event_el, 'Direction', code=text_of(direction.code if direction else None)
                      ).text = text_of(direction.name if direction else None)
        ET.SubElement(event_el, 'Volume').text = text_of(event.Volume)
        ET.SubElement(event_el, 'EffTut').text = text_of(event.EffTut)
        ET.SubElement(event_el, 'EffRub').text = text_of(event.EffRub)
        ET.SubElement(event_el, 'ExpectedQuarter').text = text_of(event.ExpectedQuarter)
        ET.SubElement(event_el, 'EffCurrYear').text = text_of(event.EffCurrYear)
        ET.SubElement(event_el, 'Payback').text = text_of(event.Payback)
        ET.SubElement(event_el, 'ObchVolumeFin').text = text_of(event.ObchVolumeFin)
        ET.SubElement(event_el, 'VolumeFinCurrentYear').text = text_of(event.VolumeFinCurrentYear)
        ET.SubElement(event_el, 'BudgetState').text = text_of(event.BudgetState)
        ET.SubElement(event_el, 'BudgetRep').text = text_of(event.BudgetRep)
        ET.SubElement(event_el, 'BudgetLoc').text = text_of(event.BudgetLoc)
        ET.SubElement(event_el, 'BudgetOther').text = text_of(event.BudgetOther)
        ET.SubElement(event_el, 'MoneyOwn').text = text_of(event.MoneyOwn)
        ET.SubElement(event_el, 'MoneyLoan').text = text_of(event.MoneyLoan)
        ET.SubElement(event_el, 'MoneyOther').text = text_of(event.MoneyOther)
        # Временно не выводим ТЭО в XML. Вложения ZIP формируются отдельно.
        # teo_el = ET.SubElement(event_el, 'TeoFiles')
        # for file in event.teo_files:
        #     ET.SubElement(teo_el, 'File').text = text_of(file.original_name)

    # «Итого по разделу» и «Всего по части».
    event_totals_el = ET.SubElement(root, 'EventTotals')
    for part in ('2', '3'):
        part_sections = {s: sections[s] for s in (f'{part}.1', f'{part}.2') if s in sections}
        rows = [('Section', s, events) for s, events in part_sections.items()]
        if rows:
            rows.append(('Part', part, sum(part_sections.values(), [])))
        for tag, code, events in rows:
            total_el = ET.SubElement(event_totals_el, tag, code=code)
            for field in EVENT_SUM_FIELDS:
                ET.SubElement(total_el, field).text = text_of(event_sum(events, field))

    # Эффект нарастающим итогом по кварталам — отдельно от мероприятий,
    # чтобы при сложении он не посчитался повторно.
    periods_el = ET.SubElement(root, 'EventPeriods')
    for event in sorted((e for e in plan_events if is_period(e) and not e.is_corrected),
                        key=lambda e: (event_type(e), e.direction.code)):
        period_el = ET.SubElement(
            periods_el, 'Period', code=text_of(event.direction.code), type=event_type(event))
        ET.SubElement(period_el, 'Name').text = text_of(event.name)
        ET.SubElement(period_el, 'EffCurrYear').text = text_of(event.EffCurrYear)

    ET.indent(root, space='  ')
    file_stream = io.BytesIO()
    file_stream.write(b"<?xml version='1.0' encoding='UTF-8'?>\n")
    file_stream.write(ET.tostring(root, encoding='utf-8'))
    file_stream.seek(0)

    return (file_stream, "application/xml", f'{plan.token}.xml')


def xlsx_to_pdf(xlsx_path, pdf_path, excel_app=None):
    """Книга Excel → PDF: через сам Excel (Windows) или через LibreOffice."""
    if excel_app is not None:
        workbook = excel_app.Workbooks.Open(xlsx_path)
        try:
            # Type=0 -> xlTypePDF
            workbook.ExportAsFixedFormat(0, pdf_path)
        finally:
            workbook.Close(SaveChanges=False)
        return

    result = run_soffice(xlsx_path, os.path.dirname(pdf_path))
    if result is None:
        raise RuntimeError('Экспорт в PDF временно недоступен: на сервере не установлен LibreOffice. '
                           'Выберите формат Excel или обратитесь в техподдержку.')

    if not os.path.exists(pdf_path):
        current_app.logger.error(f'LibreOffice не создал PDF (код {result.returncode}): {result.stderr}')
        raise RuntimeError('Не удалось сформировать PDF. Повторите попытку или выберите формат Excel.')


def export_pdf_single(plan: Plan, excel_app, temp_dir):
    import uuid as uuid_module

    xlsx_stream, _, xlsx_filename = export_xlsx_single(plan)

    unique_id = uuid_module.uuid4().hex
    xlsx_path = os.path.abspath(os.path.join(temp_dir, f'_tmp_{unique_id}.xlsx'))
    pdf_path = os.path.abspath(os.path.join(temp_dir, f'_tmp_{unique_id}.pdf'))

    with open(xlsx_path, 'wb') as f:
        f.write(xlsx_stream.getvalue())

    xlsx_to_pdf(xlsx_path, pdf_path, excel_app)

    with open(pdf_path, 'rb') as f:
        pdf_bytes = f.read()

    os.remove(xlsx_path)
    os.remove(pdf_path)

    pdf_filename = os.path.splitext(xlsx_filename)[0] + '.pdf'
    return (io.BytesIO(pdf_bytes), "application/pdf", pdf_filename)

def export_xlsx_single(plan: Plan):
    from openpyxl import Workbook
    from openpyxl.styles import Font, Alignment, Border, Side
    from openpyxl.utils import get_column_letter
    from openpyxl.worksheet.pagebreak import Break
    from openpyxl.worksheet.properties import PageSetupProperties

    export_type = type_of_export(plan)
    # ===============================
    # Шрифт и выравнивание
    # ===============================
    regular_font_9 = Font(name="Times New Roman", size=9)
    regular_font_9_italic = Font(name="Times New Roman", size=9, italic=True)
    regular_font_10 = Font(name="Times New Roman", size=10)
    regular_font_10_italic = Font(name="Times New Roman", size=10, italic=True)
    
    regular_font_11 = Font(name="Times New Roman", size=11)
    regular_font_11_italic = Font(name="Times New Roman", size=11, italic=True)
    
    regular_font_13 = Font(name="Times New Roman", size=13)
    bold_font_10 = Font(name="Times New Roman", size=10, bold=True)
    bold_font_11 = Font(name="Times New Roman", size=11, bold=True)
    bold_font_13 = Font(name="Times New Roman", size=13, bold=True)
    
    vertical_text = Alignment(horizontal="center", vertical="bottom", textRotation=90, wrap_text=True)
    top = Alignment(horizontal="center", vertical="top", wrap_text=True)
    bottom = Alignment(horizontal="center", vertical="bottom", wrap_text=True)
    bottom_left = Alignment(horizontal="left", vertical="bottom", wrap_text=True)
    center = Alignment(horizontal="center", vertical="center", wrap_text=True)
    left = Alignment(horizontal="left", vertical="center", wrap_text=True)
    right = Alignment(horizontal="right", vertical="center", wrap_text=True)
    # Длинное число уменьшается под ширину столбца, а не превращается в «###».
    number_cell = Alignment(horizontal="center", vertical="center", shrink_to_fit=True)
    
    thin_bottom = Side(border_style="thin", color="000000")
    bottom_border = Border(bottom=thin_bottom)

    thin_border = Border(
        left=Side(style="thin"), right=Side(style="thin"),
        top=Side(style="thin"), bottom=Side(style="thin")
    )

    def apply_border_to_range(ws, cell_range, border):
        """Проставляет border на КАЖДУЮ ячейку объединённого диапазона —
        Excel рисует границу по отдельным ячейкам, а не по объединению
        целиком, так что border только на "якорной" ячейке обрезался бы
        и не тянулся на всю ширину/высоту объединения."""
        for row in ws[cell_range]:
            for c in row:
                c.border = border
    
    def set_cell(ws, row_start, col_start, row_end=None, col_end=None, text="",
                        font=regular_font_10, row_height=None, alignment=left,
                        merge_direction='both', border=None):
        if merge_direction == 'horizontal':
            row_end = row_start
            if col_end is None:
                col_end = col_start
        elif merge_direction == 'vertical':
            col_end = col_start
            if row_end is None:
                row_end = row_start
        elif merge_direction == 'both':
            if row_end is None:
                row_end = row_start
            if col_end is None:
                col_end = col_start
        else:
            row_end = row_start
            col_end = col_start
        
        if row_start != row_end or col_start != col_end:
            ws.merge_cells(start_row=row_start, start_column=col_start, 
                        end_row=row_end, end_column=col_end)
        
        cell = ws.cell(row=row_start, column=col_start)
        cell.value = text
        if font:
            cell.font = font
        if alignment:
            cell.alignment = alignment
        if border:
            # Excel рисует границу по каждой отдельной ячейке, а не по
            # объединённому диапазону целиком — если поставить border
            # только на "якорную" (верхнюю левую) ячейку, линия обрежется
            # и не протянется на всю ширину объединения.
            for r in range(row_start, row_end + 1):
                for c in range(col_start, col_end + 1):
                    ws.cell(row=r, column=c).border = border

        if row_height is not None:
            for row in range(row_start, row_end + 1):
                ws.row_dimensions[row].height = row_height
        
        return cell
    
    def fit_table_to_pages(ws, title_row, keep_together):
        """Масштаб по ширине листа и разрывы страниц: строки из
        keep_together [(первая, последняя)] не разделяются."""
        page_width, page_height = 740, 480
        width = sum((ws.column_dimensions[get_column_letter(c)].width * 7 + 5) * 0.75
                    for c in range(1, ws.max_column + 1))
        scale = min(1, page_width / width)
        ws.page_setup.scale = int(scale * 100)
        ws.print_title_rows = f'{title_row}:{title_row}'

        def height(row):
            return ws.row_dimensions[row].height or 15

        capacity = page_height / scale * 0.96
        last_of = dict(keep_together)
        used, row = 0, 1
        while row <= ws.max_row:
            last = last_of.get(row, row)
            block = sum(height(r) for r in range(row, last + 1))
            if used + block > capacity and row > title_row + 1:
                ws.row_breaks.append(Break(id=row - 1))
                used = height(title_row)
            used += block
            row = last + 1

    def page_settings(ws, print_area):
        ws.print_area = print_area
        ws.page_setup.orientation = ws.ORIENTATION_LANDSCAPE
        ws.page_setup.paperSize = ws.PAPERSIZE_A4
        ws.page_margins.left = 0.7
        ws.page_margins.right = 0.7
        ws.page_margins.top = 0.75
        ws.page_margins.bottom = 0.75
        ws.page_margins.header = 0.3
        ws.page_margins.footer = 0.3

    def extract_post_and_fio_from_snapshot(snapshot):
        """Должность и ФИО по отдельности из снимка (viewed_by_snapshot,
        см. utils/plans.py::build_signer_snapshot) — он собран как
        "должность, ФИО[, тел.: номер]". "(подпись, инициалы и фамилия)"
        и "(должность)" в бланке — это подписи-пояснения к линии НАД ними
        (что на этой линии должно быть указано), а не замена самого
        текста: ФИО/должность подписавшего подставляются на саму линию,
        подписи-пояснения под линией остаются как есть."""
        if not snapshot:
            return "", ""
        parts = [p.strip() for p in snapshot.split(',') if p.strip()]
        parts = [p for p in parts if not p.startswith('тел.')]
        if not parts:
            return "", ""
        if len(parts) == 1:
            return "", parts[0]
        return parts[0], parts[-1]

    def extract_fio_from_snapshot(snapshot):
        return extract_post_and_fio_from_snapshot(snapshot)[1]

    MONTHS_RU_GENITIVE = {
        1: 'января', 2: 'февраля', 3: 'марта', 4: 'апреля', 5: 'мая', 6: 'июня',
        7: 'июля', 8: 'августа', 9: 'сентября', 10: 'октября', 11: 'ноября', 12: 'декабря',
    }

    def format_signed_date(dt):
        """Дата подписи в формате бланка — «ДД» месяц ГГГГ г. (замена
        плейсхолдера «___» ____________ 20__ г.). Подчёркивание — не
        текстом, а нижней границей самой ячейки (см. apply_border_to_range
        в местах вызова), чтобы линия не зависела от формата текста."""
        if not dt:
            return ""
        return f'«{dt.day}» {MONTHS_RU_GENITIVE[dt.month]} {dt.year} г.'

    # Пройденные этапы последней отправки плана. Подписи выводятся только в
    # утверждённом плане, до этого в бланке остаются пустые места.
    approved_steps = []
    if plan.is_approved:
        external_steps = [p for p in plan.approval_paths if not p.is_internal]
        last_cycle = max((p.cycle for p in external_steps), default=None)
        approved_steps = sorted(
            (p for p in external_steps if p.cycle == last_cycle and p.is_viewed),
            key=lambda p: p.step_order
        )

    EMPTY_SIGNER = {'org': '', 'post': '', 'fio': '', 'date': None}

    def signer_from_step(step):
        if step is None:
            return EMPTY_SIGNER
        post, fio = extract_post_and_fio_from_snapshot(step.viewed_by_snapshot)
        return {'org': step.organization.full_name if step.organization else '',
                'post': post, 'fio': fio, 'date': step.viewed_at}

    coordinators = [p for p in approved_steps if p.step_type == 'coordinator']
    department_step = next(
        (p for p in coordinators
         if p.organization and p.organization.full_name.startswith('Департамент по энергоэффективности')), None)
    region_signer = signer_from_step(next((p for p in approved_steps if p.step_type == 'region'), None))
    approver_signer = signer_from_step(next((p for p in approved_steps if p.step_type == 'approver'), None))
    department_signer = signer_from_step(department_step)
    other_signers = [signer_from_step(p) for p in coordinators if p is not department_step]

    # Кто подписал план в самой организации-разработчике.
    legal_entity_signer = dict(EMPTY_SIGNER, org=plan.organization.full_name if plan.organization else '')
    if plan.is_approved:
        post, fio = extract_post_and_fio_from_snapshot(plan.internal_signed_by_snapshot)
        legal_entity_signer.update(post=post, fio=fio, date=plan.internal_signed_at)

    def get_supervision_text():
        """Управление-надзор определяется по четвёртой с конца цифре ОКПО."""
        names = {
            '1': 'Брестское областное управление',
            '2': 'Витебское областное управление',
            '3': 'Гомельское областное управление',
            '4': 'Гродненское областное управление',
            '5': 'Минское городское управление',
            '6': 'Минское областное управление',
            '7': 'Могилевское областное управление',
            '8': 'Департамент по энергоэффективности',
        }
        okpo = str((plan.organization.okpo if plan.organization else None) or '')
        digit = okpo[-4] if len(okpo) >= 4 else ''
        if digit == '5':
            return f'{names[digit]} по надзору за рациональным использованием топливно-энергетических ресурсов'
        return (f"{names.get(digit, 'областное (городское) управление')} "
                "по надзору за рациональным использованием ТЭР")

    def wrapped_height(text, chars, line=14):
        """Высота строки под текст: объединённые ячейки Excel сам не растягивает."""
        return max(1, len(textwrap.wrap(str(text or ''), chars))) * line + 2

    def get_plan_executors():
        executors = [(e.developer_name, e.developer_phone) for e in plan.executors if e.developer_name]
        if not executors and plan.user:
            name = ' '.join(filter(None, [plan.user.last_name, plan.user.first_name, plan.user.patronymic_name]))
            executors = [(name, plan.user.telephone)] if name else []
        return executors

    def right_signature_blocks(is_large):
        others = list(other_signers)
        blocks = [
            (legal_entity_signer['org'], "(юридическое лицо)", legal_entity_signer),
            (approver_signer['org'], "(министерство, концерн, государственный комитет)", approver_signer),
        ]
        if is_large:
            committee = next((s for s in others if 'исполнительный комитет' in s['org'].lower()), EMPTY_SIGNER)
            if committee in others:
                others.remove(committee)
            blocks.append((committee['org'], "(облисполком, горисполком)", committee))
        return blocks + [(s['org'], "(согласующая организация)", s) for s in others]

    def draw_signatures(ws, start_row, left_blocks, right_blocks, left_cols, right_cols):
        """Подписи под таблицей в две колонки, ниже — исполнители плана.
        Блок: (организация, пояснение под ней, подписавший). Возвращает
        диапазоны строк, которые нельзя разделять при печати."""
        row = start_row
        blocks = []
        for pair in zip_longest(left_blocks, right_blocks):
            heights = [16, 13, 13, 16, 13, 16]
            for block, (col_start, col_end) in zip(pair, (left_cols, right_cols)):
                if not block:
                    continue
                title, caption, signer = block
                chars = int(sum(ws.column_dimensions[get_column_letter(c)].width
                                for c in range(col_start, col_end + 1)))
                date_text = format_signed_date(signer['date'])
                lines = [
                    (title, regular_font_10, bottom_border if caption else None),
                    (caption, regular_font_9, None),
                    ("Документ подписан электронной цифровой подписью" if date_text else "", regular_font_9_italic, None),
                    (', '.join(filter(None, [signer['post'], signer['fio']])), regular_font_10, bottom_border),
                    ("(должность, инициалы и фамилия)", regular_font_9, None),
                    (date_text or "«___» ____________ 20__ г.", regular_font_10, None),
                ]
                for i, (text, font, border) in enumerate(lines):
                    set_cell(ws, row_start=row + i, col_start=col_start, col_end=col_end, text=text,
                             font=font, alignment=bottom_left, border=border)
                    heights[i] = max(heights[i], wrapped_height(text, chars, 13))
            for i, height in enumerate(heights):
                ws.row_dimensions[row + i].height = height
            blocks.append((row, row + len(heights)))
            row += len(heights) + 1

        for name, phone in get_plan_executors():
            set_cell(ws, row_start=row, col_start=left_cols[0], col_end=right_cols[1],
                     text=f"Исполнитель: {name}, тел.: {phone or '—'}", font=regular_font_10)
            ws.row_dimensions[row].height = 16
            row += 1

        blocks[-1] = (blocks[-1][0], row - 1)
        return blocks

    def target_text(value, places=None):
        if value is None:
            return '-'
        return str(value if places is None else round_half_up(value, places)).replace('.', ',')

    def fit_title_rows(ws):
        """Высота строк шапки титула под фактический текст."""
        for row in (2, 4, 5, 6, 7):
            left_chars = 42 if row in (4, 5) else 24
            height = max(wrapped_height(ws.cell(row, 2).value, left_chars, 15),
                         wrapped_height(ws.cell(row, 11).value, 24, 15))
            ws.row_dimensions[row].height = max(height, 18)
        # Титул всегда на одном листе.
        ws.sheet_properties.pageSetUpPr = PageSetupProperties(fitToPage=True)
        for cell in ('B2', 'K2', 'B7', 'K7'):
            ws[cell].alignment = bottom_left

    def org_small_title_xlsx(wb, plan):
        ws = wb.create_sheet("Титульный лист", 0)
        columns = [("A", 8.43), ("B", 8.43), ("C", 8.43), ("D", 8.43),
                ("E", 8.43), ("F", 8.43), ("G", 8.43), ("H", 8.43),
                ("I", 8.43), ("J", 8.43), ("K", 8.43), ("L", 8.43),
                ("M", 8.43), ("N", 8.43)]
        
        for col, width in columns:
            ws.column_dimensions[col].width = width

        for row in range(1, 34):
            if row == 3:
                ws.row_dimensions[row].height = 12
            elif row == 5:
                ws.row_dimensions[row].height = 32.25
            elif row == 7:
                ws.row_dimensions[row].height = 4
            elif row == 8:
                ws.row_dimensions[row].height = 12
            elif row == 9:
                ws.row_dimensions[row].height = 22.5
            elif row == 16:
                ws.row_dimensions[row].height = 17.5
            elif row == 17:
                ws.row_dimensions[row].height = 19.5
            elif row == 20:
                ws.row_dimensions[row].height = 16.5
            else:
                ws.row_dimensions[row].height = 15
        
        def title_first_sign():
            ws.merge_cells("B1:D1")
            ws["B1"].value = "Согласовано".upper()
            ws["B1"].font = bold_font_11

            # "(должность)"/"(подпись, инициалы и фамилия)" ниже — не
            # заменяемый текст, а подпись-пояснение к линии НАД собой (что
            # на ней должно быть указано). Поэтому сами подписи-пояснения
            # не трогаем никогда, а должность/ФИО подставляем прямо на
            # линию (с нижней границей ячейки вместо текста-подчёркивания,
            # чтобы линия не пропадала вместе с подставленным текстом).
            region_post, region_fio, region_date = region_signer['post'], region_signer['fio'], region_signer['date']

            ws.merge_cells("B2:D2")
            cell = ws["B2"]
            cell.value = region_post
            cell.font = bold_font_11
            apply_border_to_range(ws, "B2:D2", bottom_border)

            ws.merge_cells("B3:D3")
            ws["B3"].value = "(должность)"
            ws["B3"].font = regular_font_9
            ws["B3"].alignment = center

            ws.merge_cells("B4:F5")
            ws["B4"].value = get_supervision_text()
            ws["B4"].font = regular_font_11
            ws["B4"].alignment = left

            ws.merge_cells("B6:D6")
            ws["B6"].value = "Документ подписан электронной цифровой подписью" if plan.is_approved else ""
            ws["B6"].font = regular_font_9_italic
            ws["B6"].alignment = center

            ws.merge_cells("B7:D7")
            cell = ws["B7"]
            cell.value = region_fio
            cell.font = bold_font_11
            apply_border_to_range(ws, "B7:D7", bottom_border)

            ws.merge_cells("B8:D8")
            ws["B8"].value = "(подпись, инициалы и фамилия)"
            ws["B8"].font = regular_font_9
            ws["B8"].alignment = left

            ws.merge_cells("B9:E9")
            ws["B9"].value = format_signed_date(region_date) if plan.is_approved else "«___» ____________ 20__ г."
            ws["B9"].font = regular_font_11
            ws["B9"].alignment = left
            if plan.is_approved:
                apply_border_to_range(ws, "B9:E9", bottom_border)

        def title_second_sign():
            ws.merge_cells("K1:M1")
            ws["K1"].value = "Утверждаю".upper()
            ws["K1"].font = bold_font_11

            approver_post, approver_fio, approver_date = approver_signer['post'], approver_signer['fio'], approver_signer['date']

            ws.merge_cells("K2:M2")
            cell = ws["K2"]
            cell.value = approver_post
            cell.font = bold_font_11
            apply_border_to_range(ws, "K2:M2", bottom_border)

            ws.merge_cells("K3:M3")
            ws["K3"].value = "(должность)"
            ws["K3"].font = regular_font_9
            ws["K3"].alignment = center

            ws.merge_cells("K4:M4")
            cell = ws["K4"]
            cell.value = approver_signer['org']
            cell.font = regular_font_11
            cell.alignment = left
            apply_border_to_range(ws, "K4:M4", bottom_border)

            ws.merge_cells("K5:M5")
            ws["K5"].value = "(министерство, концерн, государственный комитет)"
            ws["K5"].font = regular_font_11
            ws["K5"].alignment = left

            ws.merge_cells("K6:M6")
            ws["K6"].value = "Документ подписан электронной цифровой подписью" if plan.is_approved else ""
            ws["K6"].font = regular_font_9_italic
            ws["K6"].alignment = center

            ws.merge_cells("K7:M7")
            cell = ws["K7"]
            cell.value = approver_fio
            cell.font = bold_font_11
            apply_border_to_range(ws, "K7:M7", bottom_border)

            ws.merge_cells("K8:M8")
            ws["K8"].value = "(подпись, инициалы и фамилия)"
            ws["K8"].font = regular_font_9
            ws["K8"].alignment = left

            ws.merge_cells("K9:N9")
            ws["K9"].value = format_signed_date(approver_date) if plan.is_approved else "«___» ____________ 20__ г."
            ws["K9"].font = regular_font_11
            ws["K9"].alignment = left
            if plan.is_approved:
                apply_border_to_range(ws, "K9:N9", bottom_border)

        title_first_sign()
        title_second_sign()
        fit_title_rows(ws)
        
        ws.merge_cells("A14:O15")
        ws["A14"].value = "ПЛАН МЕРОПРИЯТИЙ ПО ЭНЕРГОСБЕРЕЖЕНИЮ"
        ws["A14"].font = bold_font_13
        ws["A14"].alignment = center
                                     
        ws.merge_cells("B16:N17")
        ws["B16"].value = f"{plan.organization.full_name}"
        ws["B16"].font = regular_font_13
        ws["B16"].alignment = center
        
        for col in range(2, 15):
            ws.cell(row=17, column=col).border = bottom_border
        
        ws.merge_cells("D18:L18")
        ws["D18"].value = "(наименование юридического лица)"
        ws["D18"].font = regular_font_13
        ws["D18"].alignment = center     
                
        ws.merge_cells("B20:N20")
        ws["B20"].value = f"на {plan.year} год".upper()
        ws["B20"].font = bold_font_13
        ws["B20"].alignment = center
        
        ws.merge_cells("B25:D25")
        ws["B25"].value = "Целевые показатели:"
        ws["B25"].font = bold_font_11
        ws["B25"].alignment = center    
        
        ws.merge_cells("E25:H25")
        ws["E25"].value = "энергосбережения"
        ws["E25"].font = bold_font_11
        ws["E25"].alignment = left 
               
        ws.merge_cells("E26:H26")
        ws["E26"].value = "по экономии ТЭР"
        ws["E26"].font = bold_font_11
        ws["E26"].alignment = left   
             
        ws.merge_cells("E27:H27")
        ws["E27"].value = "по доле местных ТЭР в КПТ"
        ws["E27"].font = bold_font_11
        ws["E27"].alignment = left 
                    
        ws.merge_cells("E28:H28")
        ws["E28"].value = "по доле ВИЭ в КПТ"
        ws["E28"].font = bold_font_11
        ws["E28"].alignment = left
                    
        ws["I25"].value = "-"
        ws["I25"].font = bold_font_11
        ws["I25"].alignment = center                    
        ws["I26"].value = "-"
        ws["I26"].font = bold_font_11
        ws["I26"].alignment = center                    
        ws["I27"].value = "-"
        ws["I27"].font = bold_font_11
        ws["I27"].alignment = center                    
        ws["I28"].value = "-"
        ws["I28"].font = bold_font_11
        ws["I28"].alignment = center

        ws["J25"].value = target_text(plan.energy_saving)
        ws["J25"].font = bold_font_11
        ws["J25"].alignment = center        
        ws["J26"].value = target_text(plan.saving_fuel)
        ws["J26"].font = bold_font_11
        ws["J26"].alignment = center        
        ws["J27"].value = target_text(plan.share_fuel, 2)
        ws["J27"].font = bold_font_11
        ws["J27"].alignment = center        
        ws["J28"].value = target_text(plan.share_energy, 2)
        ws["J28"].font = bold_font_11
        ws["J28"].alignment = center       

        ws["K25"].value = "%"
        ws["K25"].font = bold_font_11
        ws["K25"].alignment = center        
        ws["K26"].value = "т у.т."
        ws["K26"].font = bold_font_11
        ws["K26"].alignment = center        
        ws["K27"].value = "%"
        ws["K27"].font = bold_font_11
        ws["K27"].alignment = center        
        ws["K28"].value = "%"
        ws["K28"].font = bold_font_11
        ws["K28"].alignment = center
      
        page_settings(ws, print_area = "A1:O32")
        
        return ws
 
    def org_large_title_xlsx(wb, plan):
        ws = wb.create_sheet("Титульный лист", 0)
        columns = [("A", 8.43), ("B", 8.43), ("C", 8.43), ("D", 8.43),
                ("E", 8.43), ("F", 8.43), ("G", 8.43), ("H", 8.43),
                ("I", 8.43), ("J", 8.43), ("K", 8.43), ("L", 8.43),
                ("M", 8.43), ("N", 8.43)]
        
        for col, width in columns:
            ws.column_dimensions[col].width = width

        for row in range(1, 34):
            if row == 3:
                ws.row_dimensions[row].height = 12
            elif row == 5:
                ws.row_dimensions[row].height = 32.25
            elif row == 7:
                ws.row_dimensions[row].height = 4
            elif row == 8:
                ws.row_dimensions[row].height = 12
            elif row == 9:
                ws.row_dimensions[row].height = 22.5
            elif row == 16:
                ws.row_dimensions[row].height = 17.5
            elif row == 17:
                ws.row_dimensions[row].height = 19.5
            elif row == 20:
                ws.row_dimensions[row].height = 16.5
            else:
                ws.row_dimensions[row].height = 15
        
        def title_first_sign():
            ws.merge_cells("B1:D1")
            ws["B1"].value = "Согласовано".upper()
            ws["B1"].font = bold_font_11

            ws.merge_cells("B2:D2")
            ws["B2"].value = department_signer['post']
            ws["B2"].font = bold_font_11
            apply_border_to_range(ws, "B2:D2", bottom_border)
            
            ws.merge_cells("B3:D3")
            ws["B3"].value = "(должность)"
            ws["B3"].font = regular_font_9
            ws["B3"].alignment = center
                    
            ws.merge_cells("B4:F4")
            ws["B4"].value = "Департамента по энергоэффективности"
            ws["B4"].font = regular_font_11
            ws["B4"].alignment = left
                                
            ws.merge_cells("B5:F5")
            ws["B5"].value = 'Госстандарта'
            ws["B5"].font = regular_font_11
            ws["B5"].alignment = left

            ws.merge_cells("B6:D6")
            ws["B6"].value = "Документ подписан электронной цифровой подписью" if department_signer['date'] else ""
            ws["B6"].font = regular_font_9_italic
            ws["B6"].alignment = center

            ws.merge_cells("B7:D7")
            ws["B7"].value = department_signer['fio']
            ws["B7"].font = bold_font_11
            apply_border_to_range(ws, "B7:D7", bottom_border)

            ws.merge_cells("B8:D8")
            ws["B8"].value = "(подпись, инициалы и фамилия)"
            ws["B8"].font = regular_font_9
            ws["B8"].alignment = left

            ws.merge_cells("B9:E9")
            ws["B9"].value = format_signed_date(department_signer['date']) or "«___» ____________ 20__ г."
            ws["B9"].font = regular_font_11
            ws["B9"].alignment = left

        def title_second_sign():
            ws.merge_cells("K1:M1")
            ws["K1"].value = "Утверждаю".upper()
            ws["K1"].font = bold_font_11

            approver_post, approver_fio, approver_date = approver_signer['post'], approver_signer['fio'], approver_signer['date']

            ws.merge_cells("K2:M2")
            cell = ws["K2"]
            cell.value = approver_post
            cell.font = bold_font_11
            apply_border_to_range(ws, "K2:M2", bottom_border)

            ws.merge_cells("K3:M3")
            ws["K3"].value = "(должность)"
            ws["K3"].font = regular_font_9
            ws["K3"].alignment = center

            ws.merge_cells("K4:M4")
            cell = ws["K4"]
            cell.value = approver_signer['org']
            cell.font = regular_font_11
            cell.alignment = left
            apply_border_to_range(ws, "K4:M4", bottom_border)

            ws.merge_cells("K5:M5")
            ws["K5"].value = "(министерство, концерн, государственный комитет)"
            ws["K5"].font = regular_font_11
            ws["K5"].alignment = left

            ws.merge_cells("K6:M6")
            ws["K6"].value = "Документ подписан электронной цифровой подписью" if plan.is_approved else ""
            ws["K6"].font = regular_font_9_italic
            ws["K6"].alignment = center

            ws.merge_cells("K7:M7")
            cell = ws["K7"]
            cell.value = approver_fio
            cell.font = bold_font_11
            apply_border_to_range(ws, "K7:M7", bottom_border)

            ws.merge_cells("K8:M8")
            ws["K8"].value = "(подпись, инициалы и фамилия)"
            ws["K8"].font = regular_font_9
            ws["K8"].alignment = left

            ws.merge_cells("K9:N9")
            ws["K9"].value = format_signed_date(approver_date) if plan.is_approved else "«___» ____________ 20__ г."
            ws["K9"].font = regular_font_11
            ws["K9"].alignment = left
            if plan.is_approved:
                apply_border_to_range(ws, "K9:N9", bottom_border)

        title_first_sign()
        title_second_sign()
        fit_title_rows(ws)
        
        ws.merge_cells("A14:O15")
        ws["A14"].value = "ПЛАН МЕРОПРИЯТИЙ ПО ЭНЕРГОСБЕРЕЖЕНИЮ"
        ws["A14"].font = bold_font_13
        ws["A14"].alignment = center
                                     
        ws.merge_cells("B16:N17")
        ws["B16"].value = f"{plan.organization.full_name}"
        ws["B16"].font = regular_font_13
        ws["B16"].alignment = center
        
        for col in range(2, 15):
            ws.cell(row=17, column=col).border = bottom_border
        
        ws.merge_cells("D18:L18")
        ws["D18"].value = "(наименование юридического лица)"
        ws["D18"].font = regular_font_13
        ws["D18"].alignment = center     
                
        ws.merge_cells("B20:N20")
        ws["B20"].value = f"на {plan.year} год".upper()
        ws["B20"].font = bold_font_13
        ws["B20"].alignment = center
        
        ws.merge_cells("B25:D25")
        ws["B25"].value = "Целевые показатели:"
        ws["B25"].font = bold_font_11
        ws["B25"].alignment = center    
        
        ws.merge_cells("E25:H25")
        ws["E25"].value = "энергосбережения"
        ws["E25"].font = bold_font_11
        ws["E25"].alignment = left 
               
        ws.merge_cells("E26:H26")
        ws["E26"].value = "по экономии ТЭР"
        ws["E26"].font = bold_font_11
        ws["E26"].alignment = left   
             
        ws.merge_cells("E27:H27")
        ws["E27"].value = "по доле местных ТЭР в КПТ"
        ws["E27"].font = bold_font_11
        ws["E27"].alignment = left 
                    
        ws.merge_cells("E28:H28")
        ws["E28"].value = "по доле ВИЭ в КПТ"
        ws["E28"].font = bold_font_11
        ws["E28"].alignment = left
                    
        ws["I25"].value = "-"
        ws["I25"].font = bold_font_11
        ws["I25"].alignment = center                    
        ws["I26"].value = "-"
        ws["I26"].font = bold_font_11
        ws["I26"].alignment = center                    
        ws["I27"].value = "-"
        ws["I27"].font = bold_font_11
        ws["I27"].alignment = center                    
        ws["I28"].value = "-"
        ws["I28"].font = bold_font_11
        ws["I28"].alignment = center

        ws["J25"].value = target_text(plan.energy_saving)
        ws["J25"].font = bold_font_11
        ws["J25"].alignment = center        
        ws["J26"].value = target_text(plan.saving_fuel)
        ws["J26"].font = bold_font_11
        ws["J26"].alignment = center        
        ws["J27"].value = target_text(plan.share_fuel, 2)
        ws["J27"].font = bold_font_11
        ws["J27"].alignment = center        
        ws["J28"].value = target_text(plan.share_energy, 2)
        ws["J28"].font = bold_font_11
        ws["J28"].alignment = center       

        ws["K25"].value = "%"
        ws["K25"].font = bold_font_11
        ws["K25"].alignment = center        
        ws["K26"].value = "т у.т."
        ws["K26"].font = bold_font_11
        ws["K26"].alignment = center        
        ws["K27"].value = "%"
        ws["K27"].font = bold_font_11
        ws["K27"].alignment = center        
        ws["K28"].value = "%"
        ws["K28"].font = bold_font_11
        ws["K28"].alignment = center
                     
        page_settings(ws, print_area = "A1:O32")
        
        return ws
 
    def min_title_xlsx(wb, plan):
        ws = wb.create_sheet("Титульный лист", 0)
        columns = [("A", 8.43), ("B", 8.43), ("C", 8.43), ("D", 8.43),
                ("E", 8.43), ("F", 8.43), ("G", 8.43), ("H", 8.43),
                ("I", 8.43), ("J", 8.43), ("K", 8.43), ("L", 8.43),
                ("M", 8.43), ("N", 8.43)]
        
        for col, width in columns:
            ws.column_dimensions[col].width = width

        for row in range(1, 34):
            if row == 3:
                ws.row_dimensions[row].height = 12
            elif row == 5:
                ws.row_dimensions[row].height = 32.25
            elif row == 7:
                ws.row_dimensions[row].height = 4
            elif row == 8:
                ws.row_dimensions[row].height = 12
            elif row == 9:
                ws.row_dimensions[row].height = 22.5
            elif row == 16:
                ws.row_dimensions[row].height = 17.5
            elif row == 17:
                ws.row_dimensions[row].height = 19.5
            elif row == 20:
                ws.row_dimensions[row].height = 16.5
            else:
                ws.row_dimensions[row].height = 15
        
        def title_first_sign():
            ws.merge_cells("B1:D1")
            ws["B1"].value = "Согласовано".upper()
            ws["B1"].font = bold_font_11

            ws.merge_cells("B2:D2")
            ws["B2"].value = "_______________________"
            ws["B2"].font = bold_font_11
            
            ws.merge_cells("B3:D3")
            ws["B3"].value = "(должность)"
            ws["B3"].font = regular_font_9
            ws["B3"].alignment = center
                    
            ws.merge_cells("B4:F4")
            ws["B4"].value = "Департамента по энергоэффективности"
            ws["B4"].font = regular_font_11
            ws["B4"].alignment = left
                            
            ws.merge_cells("B5:F5")
            ws["B5"].value = "Госстандарта"
            ws["B5"].font = regular_font_11
            ws["B5"].alignment = left
                    
            ws.merge_cells("B6:D6")
            ws["B6"].value = "Документ подписан электронной цифровой подписью"
            ws["B6"].font = regular_font_9_italic
            ws["B6"].alignment = center
            
            ws.merge_cells("B7:D7")
            ws["B7"].value = "_______________________"
            ws["B7"].font = bold_font_11
            
            ws.merge_cells("B8:D8")
            ws["B8"].value = "(подпись, инициалы и фамилия)"
            ws["B8"].font = regular_font_9
            ws["B8"].alignment = left
            
            ws.merge_cells("B9:E9")
            ws["B9"].value = "«___» ____________ 20__ г."
            ws["B9"].font = regular_font_11
            ws["B9"].alignment = left

        def title_second_sign():
            ws.merge_cells("K1:M1")
            ws["K1"].value = "Утверждаю".upper()
            ws["K1"].font = bold_font_11

            approver_post, approver_fio, approver_date = approver_signer['post'], approver_signer['fio'], approver_signer['date']

            ws.merge_cells("K2:M2")
            cell = ws["K2"]
            cell.value = approver_post
            cell.font = bold_font_11
            apply_border_to_range(ws, "K2:M2", bottom_border)

            ws.merge_cells("K3:M3")
            ws["K3"].value = "(должность)"
            ws["K3"].font = regular_font_9
            ws["K3"].alignment = center

            ws.merge_cells("K4:M4")
            cell = ws["K4"]
            cell.value = approver_signer['org']
            cell.font = regular_font_11
            cell.alignment = left
            apply_border_to_range(ws, "K4:M4", bottom_border)

            ws.merge_cells("K5:M5")
            ws["K5"].value = "(министерство, концерн, государственный комитет)"
            ws["K5"].font = regular_font_11
            ws["K5"].alignment = left

            ws.merge_cells("K6:M6")
            ws["K6"].value = "Документ подписан электронной цифровой подписью" if plan.is_approved else ""
            ws["K6"].font = regular_font_9_italic
            ws["K6"].alignment = center

            ws.merge_cells("K7:M7")
            cell = ws["K7"]
            cell.value = approver_fio
            cell.font = bold_font_11
            apply_border_to_range(ws, "K7:M7", bottom_border)

            ws.merge_cells("K8:M8")
            ws["K8"].value = "(подпись, инициалы и фамилия)"
            ws["K8"].font = regular_font_9
            ws["K8"].alignment = left

            ws.merge_cells("K9:N9")
            ws["K9"].value = format_signed_date(approver_date) if plan.is_approved else "«___» ____________ 20__ г."
            ws["K9"].font = regular_font_11
            ws["K9"].alignment = left
            if plan.is_approved:
                apply_border_to_range(ws, "K9:N9", bottom_border)

        title_first_sign()
        title_second_sign()
        
        ws.merge_cells("A12:O15")
        ws["A12"].value = "ПЕРЕЧЕНЬ МЕРОПРИЯТИЙ, НАПРАВЛЕННЫХ НА ДОСТИЖЕНИЕ ЦЕЛЕВЫХ ПОКАЗАТЕЛЕЙ В СФЕРЕ ЭНЕРГОСБЕРЕЖЕНИЯ ГОСУДАРСТВЕННОЙ ПРОГРАММЫ «УСТОЙЧИВАЯ ЭНЕРГЕТИКА И ЭНЕРГОЭФФЕКТИВНОСТЬ» "
        ws["A12"].font = bold_font_13
        ws["A12"].alignment = center
                                     
        ws.merge_cells("B16:N17")
        ws["B16"].value = f"{plan.ministry.name}"
        ws["B16"].font = regular_font_13
        ws["B16"].alignment = center
        
        for col in range(2, 15):
            ws.cell(row=17, column=col).border = bottom_border
        
        ws.merge_cells("D18:L18")
        ws["D18"].value = "(министерство, концерн, государственный комитет)"
        ws["D18"].font = regular_font_13
        ws["D18"].alignment = center     
                
        ws.merge_cells("B20:N20")
        ws["B20"].value = f"на {plan.year} год".upper()
        ws["B20"].font = bold_font_13
        ws["B20"].alignment = center
        
        ws.merge_cells("B25:D25")
        ws["B25"].value = "Целевые показатели:"
        ws["B25"].font = bold_font_11
        ws["B25"].alignment = center    
        
        ws.merge_cells("E25:H25")
        ws["E25"].value = "энергосбережения"
        ws["E25"].font = bold_font_11
        ws["E25"].alignment = left 
               
        ws.merge_cells("E26:H26")
        ws["E26"].value = "по экономии ТЭР"
        ws["E26"].font = bold_font_11
        ws["E26"].alignment = left   
             
        ws.merge_cells("E27:H27")
        ws["E27"].value = "по доле местных ТЭР в КПТ"
        ws["E27"].font = bold_font_11
        ws["E27"].alignment = left 
                    
        ws.merge_cells("E28:H28")
        ws["E28"].value = "по доле ВИЭ в КПТ"
        ws["E28"].font = bold_font_11
        ws["E28"].alignment = left
                    
        ws["I25"].value = "-"
        ws["I25"].font = bold_font_11
        ws["I25"].alignment = center                    
        ws["I26"].value = "-"
        ws["I26"].font = bold_font_11
        ws["I26"].alignment = center                    
        ws["I27"].value = "-"
        ws["I27"].font = bold_font_11
        ws["I27"].alignment = center                    
        ws["I28"].value = "-"
        ws["I28"].font = bold_font_11
        ws["I28"].alignment = center

        ws["J25"].value = target_text(plan.energy_saving)
        ws["J25"].font = bold_font_11
        ws["J25"].alignment = center        
        ws["J26"].value = target_text(plan.saving_fuel)
        ws["J26"].font = bold_font_11
        ws["J26"].alignment = center        
        ws["J27"].value = target_text(plan.share_fuel, 2)
        ws["J27"].font = bold_font_11
        ws["J27"].alignment = center        
        ws["J28"].value = target_text(plan.share_energy, 2)
        ws["J28"].font = bold_font_11
        ws["J28"].alignment = center       

        ws["K25"].value = "%"
        ws["K25"].font = bold_font_11
        ws["K25"].alignment = center        
        ws["K26"].value = "т у.т."
        ws["K26"].font = bold_font_11
        ws["K26"].alignment = center        
        ws["K27"].value = "%"
        ws["K27"].font = bold_font_11
        ws["K27"].alignment = center        
        ws["K28"].value = "%"
        ws["K28"].font = bold_font_11
        ws["K28"].alignment = center
                     
        page_settings(ws, print_area = "A1:O32")
        
        return ws
 
    def reg_title_xlsx(wb, plan):
        ws = wb.create_sheet("Титульный лист", 0)
        columns = [("A", 8.43), ("B", 8.43), ("C", 8.43), ("D", 8.43),
                ("E", 8.43), ("F", 8.43), ("G", 8.43), ("H", 8.43),
                ("I", 8.43), ("J", 8.43), ("K", 8.43), ("L", 8.43),
                ("M", 8.43), ("N", 8.43)]
        
        for col, width in columns:
            ws.column_dimensions[col].width = width

        for row in range(1, 34):
            if row == 3:
                ws.row_dimensions[row].height = 12
            elif row == 5:
                ws.row_dimensions[row].height = 32.25
            elif row == 7:
                ws.row_dimensions[row].height = 4
            elif row == 8:
                ws.row_dimensions[row].height = 12
            elif row == 9:
                ws.row_dimensions[row].height = 22.5
            elif row == 16:
                ws.row_dimensions[row].height = 17.5
            elif row == 17:
                ws.row_dimensions[row].height = 19.5
            elif row == 20:
                ws.row_dimensions[row].height = 16.5
            else:
                ws.row_dimensions[row].height = 15
        
        def title_first_sign():
            ws.merge_cells("B1:D1")
            ws["B1"].value = "Согласовано".upper()
            ws["B1"].font = bold_font_11

            ws.merge_cells("B2:D2")
            ws["B2"].value = "_______________________"
            ws["B2"].font = bold_font_11
            
            ws.merge_cells("B3:D3")
            ws["B3"].value = "(должность)"
            ws["B3"].font = regular_font_9
            ws["B3"].alignment = center
                    
            ws.merge_cells("B4:F4")
            ws["B4"].value = "Департамента по энергоэффективности"
            ws["B4"].font = regular_font_11
            ws["B4"].alignment = left
                            
            ws.merge_cells("B5:F5")
            ws["B5"].value = "Госстандарта"
            ws["B5"].font = regular_font_11
            ws["B5"].alignment = left
                    
            ws.merge_cells("B6:D6")
            ws["B6"].value = "Документ подписан электронной цифровой подписью"
            ws["B6"].font = regular_font_9_italic
            ws["B6"].alignment = center
            
            ws.merge_cells("B7:D7")
            ws["B7"].value = "_______________________"
            ws["B7"].font = bold_font_11
            
            ws.merge_cells("B8:D8")
            ws["B8"].value = "(подпись, инициалы и фамилия)"
            ws["B8"].font = regular_font_9
            ws["B8"].alignment = left
            
            ws.merge_cells("B9:E9")
            ws["B9"].value = "«___» ____________ 20__ г."
            ws["B9"].font = regular_font_11
            ws["B9"].alignment = left

        def title_second_sign():
            ws.merge_cells("K1:M1")
            ws["K1"].value = "Утверждаю".upper()
            ws["K1"].font = bold_font_11

            ws.merge_cells("K2:M2")
            ws["K2"].value = "_______________________"
            ws["K2"].font = bold_font_11
            
            ws.merge_cells("K3:M3")
            ws["K3"].value = "(должность)"
            ws["K3"].font = regular_font_9
            ws["K3"].alignment = center
                    
            ws.merge_cells("K4:M4")
            ws["K4"].value = "_______________________"
            ws["K4"].font = regular_font_11
            ws["K4"].alignment = left
                            
            ws.merge_cells("K5:M5")
            ws["K5"].value = "(обисполком, горисполком)"
            ws["K5"].font = regular_font_11
            ws["K5"].alignment = left
                    
            ws.merge_cells("K6:M6")
            ws["K6"].value = "Документ подписан электронной цифровой подписью"
            ws["K6"].font = regular_font_9_italic
            ws["K6"].alignment = center
            
            ws.merge_cells("K7:M7")
            ws["K7"].value = "_______________________"
            ws["K7"].font = bold_font_11
            
            ws.merge_cells("K8:M8")
            ws["K8"].value = "(подпись, инициалы и фамилия)"
            ws["K8"].font = regular_font_9
            ws["K8"].alignment = left
            
            ws.merge_cells("K9:N9")
            ws["K9"].value = "«___» ____________ 20__ г."
            ws["K9"].font = regular_font_11
            ws["K9"].alignment = left
        
        title_first_sign()
        title_second_sign()
        
        ws.merge_cells("A12:O15")
        ws["A12"].value = "ПЕРЕЧЕНЬ МЕРОПРИЯТИЙ, НАПРАВЛЕННЫХ НА ДОСТИЖЕНИЕ ЦЕЛЕВЫХ ПОКАЗАТЕЛЕЙ В СФЕРЕ ЭНЕРГОСБЕРЕЖЕНИЯ ГОСУДАРСТВЕННОЙ ПРОГРАММЫ «УСТОЙЧИВАЯ ЭНЕРГЕТИКА И ЭНЕРГОЭФФЕКТИВНОСТЬ» "
        ws["A12"].font = bold_font_13
        ws["A12"].alignment = center
                                     
        ws.merge_cells("B16:N17")
        ws["B16"].value = f"{plan.region.name}"
        ws["B16"].font = regular_font_13
        ws["B16"].alignment = center
        
        for col in range(2, 15):
            ws.cell(row=17, column=col).border = bottom_border
        
        ws.merge_cells("D18:L18")
        ws["D18"].value = "(обисполком, горисполком)"
        ws["D18"].font = regular_font_13
        ws["D18"].alignment = center     
                
        ws.merge_cells("B20:N20")
        ws["B20"].value = f"на {plan.year} год".upper()
        ws["B20"].font = bold_font_13
        ws["B20"].alignment = center
        
        ws.merge_cells("B25:D25")
        ws["B25"].value = "Целевые показатели:"
        ws["B25"].font = bold_font_11
        ws["B25"].alignment = center    
        
        ws.merge_cells("E25:H25")
        ws["E25"].value = "энергосбережения"
        ws["E25"].font = bold_font_11
        ws["E25"].alignment = left 
               
        ws.merge_cells("E26:H26")
        ws["E26"].value = "по экономии ТЭР"
        ws["E26"].font = bold_font_11
        ws["E26"].alignment = left   
             
        ws.merge_cells("E27:H27")
        ws["E27"].value = "по доле местных ТЭР в КПТ"
        ws["E27"].font = bold_font_11
        ws["E27"].alignment = left 
                    
        ws.merge_cells("E28:H28")
        ws["E28"].value = "по доле ВИЭ в КПТ"
        ws["E28"].font = bold_font_11
        ws["E28"].alignment = left
                    
        ws["I25"].value = "-"
        ws["I25"].font = bold_font_11
        ws["I25"].alignment = center                    
        ws["I26"].value = "-"
        ws["I26"].font = bold_font_11
        ws["I26"].alignment = center                    
        ws["I27"].value = "-"
        ws["I27"].font = bold_font_11
        ws["I27"].alignment = center                    
        ws["I28"].value = "-"
        ws["I28"].font = bold_font_11
        ws["I28"].alignment = center

        ws["J25"].value = target_text(plan.energy_saving)
        ws["J25"].font = bold_font_11
        ws["J25"].alignment = center        
        ws["J26"].value = target_text(plan.saving_fuel)
        ws["J26"].font = bold_font_11
        ws["J26"].alignment = center        
        ws["J27"].value = target_text(plan.share_fuel, 2)
        ws["J27"].font = bold_font_11
        ws["J27"].alignment = center        
        ws["J28"].value = target_text(plan.share_energy, 2)
        ws["J28"].font = bold_font_11
        ws["J28"].alignment = center       

        ws["K25"].value = "%"
        ws["K25"].font = bold_font_11
        ws["K25"].alignment = center        
        ws["K26"].value = "т у.т."
        ws["K26"].font = bold_font_11
        ws["K26"].alignment = center        
        ws["K27"].value = "%"
        ws["K27"].font = bold_font_11
        ws["K27"].alignment = center        
        ws["K28"].value = "%"
        ws["K28"].font = bold_font_11
        ws["K28"].alignment = center
                     
        page_settings(ws, print_area = "A1:O32")
        
        return ws
 
    def first_half_xlsx(wb, plan):
        ws = wb.create_sheet("Часть 1")
        columns = [("A", 5.43), ("B", 58), ("C", 14), ("D", 10),
                ("E", 10), ("F", 10), ("G", 18.29)]

        for col, width in columns:
            ws.column_dimensions[col].width = width

        for row, height in ((1, 21), (2, 12), (3, 85.5)):
            ws.row_dimensions[row].height = height

        thin_border = Border(
            left=Side(style="thin"), right=Side(style="thin"),
            top=Side(style="thin"), bottom=Side(style="thin")
        )

        ws.merge_cells("A1:G1")
        ws["A1"].value = "Часть 1. Показатели использования топливно-энергетических ресурсов"
        ws["A1"].font = bold_font_13
        ws["A1"].alignment = center
        ws.merge_cells("A2:G2")
        ws["A2"].value = ""
        ws["A2"].font = bold_font_13
        ws["A2"].alignment = center

        configs = sorted(plan.column_configs, key=lambda x: x.year)
        headers = [
            "№ п/п",
            "Основные показатели использования ТЭР",
            "Единица измерения",
            f"{plan.year - 2} г. {configs[0].label}",
            f"{plan.year - 1} г. {configs[1].label}",
            f"{plan.year} г. {configs[2].label}",
            "Изменение ТЭР прогнозного года к предыдущему (увеличение +, уменьшение -)"
        ]

        ws.append(headers)

        for col in range(1, len(headers) + 1):
            cell = ws.cell(row=3, column=col)
            cell.font = bold_font_11
            cell.alignment = center
            cell.border = thin_border

        # Те же округлённые значения, что и на странице плана.
        display_tut = get_display_tut(plan.indicators_usage)

        previous_group = None
        row_index = 3
        keep_together = []

        for usage in sorted_usages(plan):
            group = usage.indicator.Group
            is_header = group is not None and group != previous_group
            previous_group = group
            group_value = ""
            if is_header:
                # Дробные номера текстом: число 1.1 русский Excel покажет как 1,1.
                group_value = int(group) if float(group).is_integer() else str(group)

            unit_name = usage.indicator.unit.name
            tut = display_tut[usage.id]

            # Строки показателя: (единица, [год-2, год-1, год, изменение], знаки).
            if group in (5, 6):
                lines = [(unit_name, ['x', 'x', tut[2], 'x'], tut_decimals(group))]
            elif unit_name == '%' or is_tut_unit(unit_name):
                lines = [(unit_name, [*tut, tut[2] - tut[1]], tut_decimals(group))]
            else:
                natural, places = natural_values(usage)
                lines = [
                    (unit_name, [*natural, natural[2] - natural[1]], places),
                    ('т у. т.', [*tut, tut[2] - tut[1]], tut_decimals(group)),
                ]

            name = (usage.indicator.name or "-") + (f" ({usage.note})" if usage.note else "")
            first_row = row_index + 1
            font = bold_font_11 if is_header else regular_font_11

            for unit, values, places in lines:
                row_index += 1
                is_first = row_index == first_row
                row = [group_value if is_first else '', name if is_first else '', unit, *values]
                for col, value in enumerate(row, start=1):
                    is_number = col > 3 and value != 'x'
                    cell = ws.cell(row=row_index, column=col, value=float(value) if is_number else value)
                    cell.font = font
                    cell.alignment = center if col != 2 else left
                    cell.border = thin_border
                    if is_number:
                        cell.number_format = '0.' + '0' * places if places else '0'
                    elif isinstance(value, str):
                        cell.number_format = '@'

            height = max(16, wrapped_height(name, 54, 15) / len(lines))
            for row in range(first_row, row_index + 1):
                ws.row_dimensions[row].height = height
            keep_together.append((first_row, row_index))
            if len(lines) > 1:
                for col in (1, 2):
                    ws.merge_cells(start_row=first_row, start_column=col, end_row=row_index, end_column=col)

        def min_signatures_indicators_xlsx(ws, start_row, plan):
             
            set_cell(ws, row_start=start_row+2, col_start=2, col_end=2, merge_direction='horizontal', row_height=31,
                    text="Департамент по энергоэффективности Госстандарта", font=bold_font_11)
            
            set_cell(ws, row_start=start_row+3, col_start=2, row_end=start_row+4, col_end=2, 
                    text="Отдел анализа и прогнозирования развития энергосбережения производственно-технического управления", font=regular_font_10)
            
            set_cell(ws, row_start=start_row+5, col_start=2, col_end=2, 
                    text="Документ подписан электронной цифровой подписью", merge_direction='horizontal', font=regular_font_9_italic, alignment=bottom_left)   
              
            set_cell(ws, row_start=start_row+6, col_start=2, col_end=2, 
                    text="_______________________", merge_direction='horizontal', row_height=5, alignment=bottom_left)   
                       
            set_cell(ws, row_start=start_row+7, col_start=2, col_end=2, 
                    text="(подпись, инициалы и фамилия)", merge_direction='horizontal', font=regular_font_9, row_height=11, alignment=bottom_left) 
             
            set_cell(ws, row_start=start_row+8, col_start=2, col_end=2, 
                    text="«___» ____________ 20__ г.", merge_direction='horizontal')  
                    
            set_cell(ws, row_start=start_row+3, col_start=4, col_end=7, 
                    text="__________________________________", merge_direction='horizontal')           
                                   
            set_cell(ws, row_start=start_row+4, col_start=4, col_end=7, 
                    text="(министерство, концерн, государственный коммитет)", merge_direction='horizontal', font=regular_font_9, alignment=left)      
                     
            set_cell(ws, row_start=start_row+5, col_start=4, col_end=7, 
                    text="Документ подписан электронной цифровой подписью", merge_direction='horizontal', font=regular_font_9_italic, alignment=left)
                     
            set_cell(ws, row_start=start_row+6, col_start=4, col_end=7, 
                    text="_______________________", merge_direction='horizontal', row_height=5, alignment=bottom_left)   
                       
            set_cell(ws, row_start=start_row+7, col_start=4, col_end=7, 
                    text="(подпись, инициалы и фамилия)", merge_direction='horizontal', font=regular_font_9, row_height=11, alignment=left) 
                         
            set_cell(ws, row_start=start_row+8, col_start=4, col_end=7, 
                    text="«___» ____________ 20__ г.", merge_direction='horizontal')           
        
        def reg_signatures_indicators_xlsx(ws, start_row, plan):          
            set_cell(ws, row_start=start_row+2, col_start=2, col_end=2, merge_direction='horizontal', row_height=31,
                    text="Департамент по энергоэффективности Госстандарта", font=bold_font_11)
            
            set_cell(ws, row_start=start_row+3, col_start=2, row_end=start_row+4, col_end=2, 
                    text="Отдел анализа и прогнозирования развития энергосбережения производственно-технического управления", font=regular_font_10)
            
            set_cell(ws, row_start=start_row+5, col_start=2, col_end=2, 
                    text="Документ подписан электронной цифровой подписью", merge_direction='horizontal', font=regular_font_9_italic, alignment=bottom_left)   
              
            set_cell(ws, row_start=start_row+6, col_start=2, col_end=2, 
                    text="_______________________", merge_direction='horizontal', row_height=5, alignment=bottom_left)   
                       
            set_cell(ws, row_start=start_row+7, col_start=2, col_end=2, 
                    text="(подпись, инициалы и фамилия)", merge_direction='horizontal', font=regular_font_9, row_height=11, alignment=bottom_left) 
             
            set_cell(ws, row_start=start_row+8, col_start=2, col_end=2, 
                    text="«___» ____________ 20__ г.", merge_direction='horizontal')  
                       
            set_cell(ws, row_start=start_row+10, col_start=2, col_end=2, 
                    text=f"{plan.region.name} областное (городское) управление по надзору за рациональным использованием ТЭР", merge_direction='horizontal')   
              
            set_cell(ws, row_start=start_row+11, col_start=2, col_end=2, 
                    text="Документ подписан электронной цифровой подписью", merge_direction='horizontal', font=regular_font_9_italic, alignment=bottom_left)   
              
            set_cell(ws, row_start=start_row+12, col_start=2, col_end=2, 
                    text="_______________________", merge_direction='horizontal', row_height=5, alignment=bottom_left)   
                       
            set_cell(ws, row_start=start_row+13, col_start=2, col_end=2, 
                    text="(подпись, инициалы и фамилия)", merge_direction='horizontal', font=regular_font_9, row_height=11, alignment=bottom_left) 
             
            set_cell(ws, row_start=start_row+14, col_start=2, col_end=2, 
                    text="«___» ____________ 20__ г.", merge_direction='horizontal')  
                    
            set_cell(ws, row_start=start_row+3, col_start=4, col_end=7, 
                    text="__________________________________", merge_direction='horizontal')           
                                   
            set_cell(ws, row_start=start_row+4, col_start=4, col_end=7, 
                    text="(облисполком, горисполком)", merge_direction='horizontal', font=regular_font_9, alignment=left)      
                     
            set_cell(ws, row_start=start_row+5, col_start=4, col_end=7, 
                    text="Документ подписан электронной цифровой подписью", merge_direction='horizontal', font=regular_font_9_italic, alignment=left)
                     
            set_cell(ws, row_start=start_row+6, col_start=4, col_end=7, 
                    text="_______________________", merge_direction='horizontal', row_height=5, alignment=bottom_left)   
                       
            set_cell(ws, row_start=start_row+7, col_start=4, col_end=7, 
                    text="(подпись, инициалы и фамилия)", merge_direction='horizontal', font=regular_font_9, row_height=11, alignment=left) 
                         
            set_cell(ws, row_start=start_row+8, col_start=4, col_end=7, 
                    text="«___» ____________ 20__ г.", merge_direction='horizontal')   
        
        if export_type in ("org_small", "org_large"):
            left_blocks = [(get_supervision_text(), "", region_signer)]
            if export_type == "org_large":
                left_blocks.insert(0, (
                    "Департамент по энергоэффективности Госстандарта",
                    "Отдел анализа и прогнозирования развития энергосбережения производственно-технического управления",
                    department_signer))
            keep_together += draw_signatures(ws, row_index + 2, left_blocks,
                                             right_signature_blocks(export_type == "org_large"), (2, 2), (4, 7))
        elif export_type == "ministry":
            min_signatures_indicators_xlsx(ws, row_index + 1, plan)
        elif export_type == "region":
            reg_signatures_indicators_xlsx(ws, row_index + 1, plan)
        else:
            ValueError("Erorr export_type 1sthalf")
            
        page_settings(ws, print_area=f"A1:G{ws.max_row}")
        fit_table_to_pages(ws, 3, keep_together)
        return ws

    def create_events_sheet(wb, plan, sheet_name, title, is_increase=False):
        ws = wb.create_sheet(sheet_name)
        
        columns = [
            ("A", 4), ("B", 15.75), ("C", 22), ("D", 6),
            ("E", 6.75), ("F", 8), ("G", 9), ("H", 6.43),
            ("I", 9.43), ("J", 5.5), ("K", 9), ("L", 9),
            ("M", 7.5), ("N", 7.5), ("O", 7.5), ("P", 7.5),
            ("Q", 9), ("R", 7.5), ("S", 7.5),
            # ("T", 14),  # Временно отключено для Excel и PDF.
        ]
        
        last_col = columns[-1][0]
        col_count = len(columns)
        for col, width in columns:
            ws.column_dimensions[col].width = width

        for row, height in ((1, 21.75), (2, 15), (3, 15), (4, 23.25), (5, 19.5), (6, 168), (7, 15)):
            ws.row_dimensions[row].height = height

        ws.merge_cells(f"A1:{last_col}1")
        ws["A1"].value = title
        ws["A1"].font = bold_font_13
        ws["A1"].alignment = center

        ws.merge_cells(f"A2:{last_col}2")
        ws["A2"].value = ""
        ws["A2"].font = bold_font_13
        ws["A2"].alignment = center

        ws.merge_cells("A3:A6"); ws["A3"].value = "№ п/п"
        ws.merge_cells("B3:B6"); ws["B3"].value = "Код основных направлений энергосбережения"
        ws.merge_cells("C3:C6"); ws["C3"].value = "Наименование мероприятия"
        ws.merge_cells("D3:D6"); ws["D3"].value = "Единица измерения"
        ws.merge_cells("E3:E6"); ws["E3"].value = "Объем внедрения"
        ws.merge_cells("F3:G5") 
        if is_increase:
            ws["F3"].value = "Условно-годовое увеличение использования местных ТЭР"
        else:
            ws["F3"].value = "Условно-годовой экономический эффект"
        ws["F6"].value = "т у.т."
        ws["G6"].value = "руб."
        ws.merge_cells("H3:H6"); ws["H3"].value = "Ожидаемый срок внедрения мероприятия, квартал"
        
        if is_increase:
            ws.merge_cells("I3:I6"); ws["I3"].value = "Ожидаемое увеличение использования местных ТЭР в текущем году, т у.т."
        else:
            ws.merge_cells("I3:I6"); ws["I3"].value = "Ожидаемый экономический эффект от внедрения мероприятия в текущем году, т у.т."
        
        ws.merge_cells("J3:J6"); ws["J3"].value = "Срок окупаемости, лет"
        ws.merge_cells("K3:K6"); ws["K3"].value = "Общий объем финансирования, руб."
        ws.merge_cells("L3:L6"); ws["L3"].value = "Объем финансирования в текущем году, руб."
        ws.merge_cells("M3:S3"); ws["M3"].value = "источники финансирования, руб."
        ws.merge_cells("M4:P4"); ws["M4"].value = "бюджетные"
        ws.merge_cells("M5:M6"); ws["M5"].value = "республиканский бюджет на финансирование госпрограммы"
        ws.merge_cells("N5:N6"); ws["N5"].value = "республиканский бюджет"
        ws.merge_cells("O5:O6"); ws["O5"].value = "местный бюджет"
        ws.merge_cells("P5:P6"); ws["P5"].value = "другие"
        ws.merge_cells("Q4:Q6"); ws["Q4"].value = "собственные средства организации"
        ws.merge_cells("R4:R6"); ws["R4"].value = "кредиты банков, займы"
        ws.merge_cells("S4:S6"); ws["S4"].value = "Иные"
        # ws.merge_cells("T3:T6"); ws["T3"].value = "ТЭО"

        for row in ws.iter_rows(min_row=3, max_row=6, min_col=1, max_col=col_count):
            for cell in row:
                if not cell.value:
                    continue
                if cell.coordinate in ("D3", "E3", "F6", "G6", "J3", "K3", "L3", "H3", "I3", "M5", "N5", "O5", "P5", "Q4", "R4", "S4", "T3"):
                    cell.alignment = vertical_text
                else:
                    cell.alignment = top
                cell.font = regular_font_10

        row_index = 7
        for col in range(1, col_count + 1):
            cell = ws.cell(row=row_index, column=col, value=col)
            cell.alignment = center
            cell.font = regular_font_10
            
        # Те же строки и в том же порядке, что на странице плана
        # (api_bp.get_events_data).
        plan_events = sorted(
            (e for e in plan.events if e.direction and (e.is_increase if is_increase else e.is_econom)),
            key=lambda e: e.id
        )
        events = [e for e in plan_events if e.direction.code not in PERIOD_CODES and not e.is_corrected]
        events_corrected = [e for e in plan_events if e.direction.code not in PERIOD_CODES and e.is_corrected]
        events_periods = [e for e in plan_events if e.direction.code in PERIOD_CODES and not e.is_corrected]

        value_fields = ['Volume', 'EffTut', 'EffRub', 'ExpectedQuarter', 'EffCurrYear', 'Payback', *EVENT_SUM_FIELDS[3:]]
        number_formats = {6: '0.00', 9: '0.00', 10: '0.0'}
        sum_cols = {value_fields.index(field) + 5: field for field in EVENT_SUM_FIELDS}

        def add_total_row(title, execs, font):
            nonlocal row_index

            row_index += 1
            ws.merge_cells(start_row=row_index, start_column=1, end_row=row_index, end_column=3)
            ws.cell(row=row_index, column=1, value=title).alignment = left
            ws.cell(row=row_index, column=1).font = font
            for col in range(4, 20):
                field = sum_cols.get(col)
                cell = ws.cell(row=row_index, column=col, value=event_sum(execs, field) if field else '-')
                cell.alignment = number_cell
                cell.font = font
                cell.number_format = number_formats.get(col, '0')

        def add_section(number, subject, edition):
            nonlocal row_index

            execs = events_corrected if number.endswith('.2') else events
            row_index += 1
            ws.merge_cells(start_row=row_index, start_column=1, end_row=row_index, end_column=col_count)
            ws.cell(row=row_index, column=1, value=f"Раздел {number} Мероприятия по {subject} ({edition})").font = bold_font_10
            ws.cell(row=row_index, column=1).alignment = center

            if not execs:
                row_index += 1
                ws.merge_cells(start_row=row_index, start_column=1, end_row=row_index, end_column=col_count)
                ws.cell(row=row_index, column=1, value=f"Отсутствуют мероприятия по {subject} ({edition})").font = regular_font_10_italic
                ws.cell(row=row_index, column=1).alignment = center
                return

            for idx, event in enumerate(execs, start=1):
                row_index += 1
                unit_name = event.direction.unit.name if event.direction.unit else ''
                # files = [f.original_name or 'ТЭО' for f in event.teo_files]
                row = [idx, event.display_code or event.direction.code, event.name, unit_name,
                       *(getattr(event, field) for field in value_fields)]
                # row.append('\n'.join(files))
                for col, value in enumerate(row, start=1):
                    cell = ws.cell(row=row_index, column=col, value=value)
                    cell.alignment = left if col in (3, 20) else center if col in (2, 4) else number_cell
                    cell.font = regular_font_9 if col == 20 else regular_font_10
                    if col >= 5:
                        cell.number_format = number_formats.get(col, '0')
                # Больше 409 пунктов строка Excel быть не может.
                ws.row_dimensions[row_index].height = min(409, max(
                    wrapped_height(event.name, 21, 13), wrapped_height(unit_name, 6, 13),
                    # sum(wrapped_height(name, 16, 12) for name in files),
                    16))

            add_total_row(f"Итого по разделу {number}", execs, regular_font_10_italic)

        def add_periods():
            nonlocal row_index

            values = {e.direction.code: e.EffCurrYear for e in events_periods}
            for code, name in PERIOD_NAMES.items():
                row_index += 1
                ws.merge_cells(start_row=row_index, start_column=1, end_row=row_index, end_column=8)
                ws.cell(row=row_index, column=1, value=name).font = regular_font_10
                ws.cell(row=row_index, column=1).alignment = left
                cell = ws.cell(row=row_index, column=9, value=values.get(code) or 0)
                cell.alignment = number_cell
                cell.font = regular_font_10
                cell.number_format = '0.00'
                ws.merge_cells(start_row=row_index, start_column=10, end_row=row_index, end_column=col_count)

        part = 3 if is_increase else 2
        subject = "увеличению использования местных ТЭР" if is_increase else "экономии ТЭР"
        add_section(f"{part}.1", subject, "первоначальная редакция")
        add_section(f"{part}.2", subject, "включенные в план при внесении в него изменений")
        add_total_row(f"Всего по части {part}, в том числе:", events + events_corrected, bold_font_10)
        add_periods()

        for row in ws.iter_rows(min_row=3, max_row=row_index, min_col=1, max_col=col_count):
            for cell in row:
                cell.border = thin_border

        def min_signatures_events(ws, start_row, plan):
            big_space = " " * 10
            text = f"Стоимость 1 т у.т. принята равной{big_space}долларов, при курсе{big_space}руб."
            set_cell(ws, row_start=start_row, col_start=2, col_end=9, text=text, font=regular_font_10_italic, row_height=None)

            set_cell(ws, row_start=start_row+2, col_start=2, col_end=9, merge_direction='horizontal', text="Департамент по энергоэффективности Госстандарта", font=bold_font_11)
            set_cell(ws, row_start=start_row+3, col_start=2, col_end=9, row_height=50, merge_direction='horizontal', text="Производственно-техническое управление")
            set_cell(ws, row_start=start_row+4, col_start=2, col_end=3, text="Документ подписан электронной цифровой подписью", merge_direction='horizontal', font=regular_font_9_italic, alignment=center)
            set_cell(ws, row_start=start_row+5, col_start=2, col_end=3, text="_______________________", merge_direction='horizontal', row_height=5, alignment=bottom_left)
            set_cell(ws, row_start=start_row+6, col_start=2, col_end=3, text="(подпись, инициалы и фамилия)", merge_direction='horizontal', font=regular_font_9, row_height=11, alignment=center)
            set_cell(ws, row_start=start_row+7, col_start=2, col_end=3, text="«___» ____________ 20__ г.", merge_direction='horizontal')

            set_cell(ws, row_start=start_row+9, col_start=2, col_end=4, text="Управление экономики и финансов", merge_direction='horizontal')
            set_cell(ws, row_start=start_row+10, col_start=2, col_end=4, text="Документ подписан электронной цифровой подписью", merge_direction='horizontal', font=regular_font_9_italic, alignment=center)
            set_cell(ws, row_start=start_row+11, col_start=2, col_end=4, text="_______________________", merge_direction='horizontal', row_height=5, alignment=bottom_left)
            set_cell(ws, row_start=start_row+12, col_start=2, col_end=4, text="(подпись, инициалы и фамилия)", merge_direction='horizontal', font=regular_font_9, row_height=11, alignment=left)
            set_cell(ws, row_start=start_row+13, col_start=2, col_end=4, text="«___» ____________ 20__ г.", merge_direction='horizontal')
            
            set_cell(ws, row_start=start_row+2, col_start=12, col_end=17, text="__________________________________", merge_direction='horizontal')
            set_cell(ws, row_start=start_row+3, col_start=12, col_end=16, text="(министерство, концерн, государственный комитет)", merge_direction='horizontal', font=regular_font_9, alignment=center)
            set_cell(ws, row_start=start_row+4, col_start=12, col_end=15, text="Документ подписан электронной цифровой подписью", merge_direction='horizontal', font=regular_font_9_italic, alignment=center)
            set_cell(ws, row_start=start_row+5, col_start=12, col_end=15, text="_______________________", merge_direction='horizontal', row_height=5, alignment=bottom_left)
            set_cell(ws, row_start=start_row+6, col_start=12, col_end=15, text="(подпись, инициалы и фамилия)", merge_direction='horizontal', font=regular_font_9, row_height=11, alignment=left)
            set_cell(ws, row_start=start_row+7, col_start=12, col_end=15, text="«___» ____________ 20__ г.", merge_direction='horizontal')

        def reg_signatures_events(ws, start_row, plan):
            big_space = " " * 10
            text = f"Стоимость 1 т у.т. принята равной{big_space}долларов, при курсе{big_space}руб."
            set_cell(ws, row_start=start_row, col_start=2, col_end=9, text=text, font=regular_font_10_italic, row_height=None)

            set_cell(ws, row_start=start_row+2, col_start=2, col_end=9, merge_direction='horizontal', font=bold_font_11, text="Департамент по энергоэффективности Госстандарта")
            set_cell(ws, row_start=start_row+4, col_start=2, col_end=9, merge_direction='horizontal', text="Производственно-техническое управление")
            set_cell(ws, row_start=start_row+5, col_start=2, col_end=3, text="Документ подписан электронной цифровой подписью", merge_direction='horizontal', font=regular_font_9_italic, alignment=center)
            set_cell(ws, row_start=start_row+6, col_start=2, col_end=3, text="_______________________", merge_direction='horizontal', row_height=5, alignment=bottom_left)
            set_cell(ws, row_start=start_row+7, col_start=2, col_end=3, text="(подпись, инициалы и фамилия)", merge_direction='horizontal', font=regular_font_9, row_height=11, alignment=center)
            set_cell(ws, row_start=start_row+8, col_start=2, col_end=3, text="«___» ____________ 20__ г.", merge_direction='horizontal')

            set_cell(ws, row_start=start_row+9, col_start=2, col_end=9, merge_direction='horizontal', text="Управление экономики и финансов")
            set_cell(ws, row_start=start_row+10, col_start=2, col_end=3, text="Документ подписан электронной цифровой подписью", merge_direction='horizontal', font=regular_font_9_italic, alignment=center)
            set_cell(ws, row_start=start_row+11, col_start=2, col_end=3, text="_______________________", merge_direction='horizontal', row_height=5, alignment=bottom_left)
            set_cell(ws, row_start=start_row+12, col_start=2, col_end=3, text="(подпись, инициалы и фамилия)", merge_direction='horizontal', font=regular_font_9, row_height=11, alignment=center)
            set_cell(ws, row_start=start_row+13, col_start=2, col_end=3, text="«___» ____________ 20__ г.", merge_direction='horizontal')

            set_cell(ws, row_start=start_row+14, col_start=2, col_end=9, row_height=30, merge_direction='horizontal',
                     text=f"{plan.region.name} областное (городское) управление по надзору за рациональным использованием ТЭР")
            set_cell(ws, row_start=start_row+15, col_start=2, col_end=3, text="Документ подписан электронной цифровой подписью", merge_direction='horizontal', font=regular_font_9_italic, alignment=center)
            set_cell(ws, row_start=start_row+16, col_start=2, col_end=3, text="_______________________", merge_direction='horizontal', row_height=5, alignment=bottom_left)
            set_cell(ws, row_start=start_row+17, col_start=2, col_end=3, text="(подпись, инициалы и фамилия)", merge_direction='horizontal', font=regular_font_9, row_height=11, alignment=center)
            set_cell(ws, row_start=start_row+18, col_start=2, col_end=3, text="«___» ____________ 20__ г.", merge_direction='horizontal')
            
            set_cell(ws, row_start=start_row+3, col_start=12, col_end=17, text="__________________________________", merge_direction='horizontal')
            set_cell(ws, row_start=start_row+4, col_start=12, col_end=16, text="(облисполком, горисполком)", merge_direction='horizontal', font=regular_font_9, alignment=center)
            set_cell(ws, row_start=start_row+5, col_start=12, col_end=15, text="Документ подписан электронной цифровой подписью", merge_direction='horizontal', font=regular_font_9_italic, alignment=center)
            set_cell(ws, row_start=start_row+6, col_start=12, col_end=15, text="_______________________", merge_direction='horizontal', row_height=5, alignment=bottom_left)
            set_cell(ws, row_start=start_row+7, col_start=12, col_end=15, text="(подпись, инициалы и фамилия)", merge_direction='horizontal', font=regular_font_9, row_height=11, alignment=left)
            set_cell(ws, row_start=start_row+8, col_start=12, col_end=15, text="«___» ____________ 20__ г.", merge_direction='horizontal')

        if export_type in ("org_small", "org_large"):
            left_blocks = [(get_supervision_text(), "", region_signer)]
            if export_type == "org_large":
                left_blocks[:0] = [
                    ("Департамент по энергоэффективности Госстандарта", "Производственно-техническое управление", department_signer),
                    ("Департамент по энергоэффективности Госстандарта", "Управление экономики и финансов", EMPTY_SIGNER),
                ]
            blank = ' ' * 10
            cost = target_text(plan.cost_per_toe_usd, 2) if plan.cost_per_toe_usd else blank
            rate = target_text(plan.usd_rate, 4) if plan.usd_rate else blank
            cost_text = f"Стоимость 1 т у.т. принята равной {cost} долларов, при курсе {rate} руб."
            if plan.usd_rate_date:
                cost_text += f" на {plan.usd_rate_date:%d.%m.%Y}"
            set_cell(ws, row_start=row_index + 1, col_start=2, col_end=12, text=cost_text, font=regular_font_10_italic)
            signature_rows = draw_signatures(ws, row_index + 3, left_blocks,
                                             right_signature_blocks(export_type == "org_large"), (2, 8), (11, 17))
        elif export_type == "ministry":
            min_signatures_events(ws, row_index + 1, plan)
        elif export_type == "region":
            reg_signatures_events(ws, row_index + 1, plan)
        else:
            ValueError("Erorr export_type events")
        
        page_settings(ws, print_area=f"A1:{last_col}{ws.max_row}")
        fit_table_to_pages(ws, 7, signature_rows)
        
        return ws

    wb = Workbook()
    default_sheet = wb.active
    wb.remove(default_sheet)
    
    if export_type == "org_small":
        title_sheet = org_small_title_xlsx(wb, plan)
        wb.active = title_sheet
    elif export_type == "org_large":
        title_sheet = org_large_title_xlsx(wb, plan)
        wb.active = title_sheet
    elif export_type == "ministry":
        title_sheet = min_title_xlsx(wb, plan)
        wb.active = title_sheet
    elif export_type == "region":
        title_sheet = reg_title_xlsx(wb, plan) 
        wb.active = title_sheet
    else:
        ValueError("Erorr export_type")

    first_half_xlsx(wb, plan)
    
    econom_events = [event for event in plan.events if event.is_econom == True]
    increase_events = [event for event in plan.events if event.is_increase == True]
                
    if econom_events:
        create_events_sheet(wb, plan, "Часть 2", "Часть 2. Мероприятия по экономии топливно-энергетических ресурсов", False)

    if increase_events:
        create_events_sheet(wb, plan, "Часть 3", "Часть 3. Мероприятия по увеличению использования местных топливно-энергетических ресурсов", True)

    file_stream = io.BytesIO()
    wb.save(file_stream)
    file_stream.seek(0)

    return (
        file_stream,
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        f'{plan.token}.xlsx'
    )
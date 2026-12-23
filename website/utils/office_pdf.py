"""Файлы Word и Excel → PDF: через Office (Windows) или LibreOffice (Linux)."""
import os
import shutil
import subprocess
import tempfile
import threading
from pathlib import Path

from flask import current_app

WORD_EXTENSIONS = {'.doc', '.docx'}

# Документы конвертируются по одному: иначе несколько человек, открывших
# большие файлы сразу, заняли бы всю память сервера.
_convert_lock = threading.Lock()


def run_soffice(src_path, out_dir):
    """Запускает LibreOffice. None — если он не установлен. PDF получает имя
    исходного файла; создан ли он, проверяет вызывающий код."""
    soffice = shutil.which('soffice') or shutil.which('libreoffice')
    if not soffice:
        return None

    # Отдельный профиль на каждый запуск: с общим профилем второй
    # одновременный запуск завершается без файла.
    with tempfile.TemporaryDirectory(prefix='enplans_lo_', ignore_cleanup_errors=True) as profile:
        return subprocess.run(
            [soffice, f'-env:UserInstallation={Path(profile).as_uri()}', '--headless', '--norestore',
             '--convert-to', 'pdf', '--outdir', out_dir, src_path],
            capture_output=True, text=True, errors='replace', timeout=180,
        )


def preview_filename(filename):
    """Имя готового PDF: он лежит рядом с исходным файлом."""
    return f'{filename}.pdf'


def word_preview(folder, filename):
    """PDF-копия файла Word для просмотра. Делается один раз, при первом
    открытии. Возвращает имя PDF в той же папке или None, если не получилось."""
    src_path = os.path.abspath(os.path.join(folder, filename))
    pdf_name = preview_filename(filename)
    pdf_path = os.path.join(os.path.dirname(src_path), pdf_name)

    with _convert_lock:
        if os.path.isfile(pdf_path):
            return pdf_name
        try:
            with tempfile.TemporaryDirectory(prefix='enplans_doc_', ignore_cleanup_errors=True) as tmp:
                tmp_pdf = os.path.join(tmp, f'{Path(filename).stem}.pdf')
                if not _word_to_pdf(src_path, tmp_pdf):
                    result = run_soffice(src_path, tmp)
                    if result is None:
                        current_app.logger.warning('Просмотр документов Word: нет ни Word, ни LibreOffice')
                        return None
                    if not os.path.isfile(tmp_pdf):
                        current_app.logger.error(
                            f'LibreOffice не создал PDF (код {result.returncode}): {result.stderr}')
                        return None
                # Сначала копия под временным именем: оборванная запись не
                # должна остаться под видом готового PDF.
                part_path = f'{pdf_path}.part'
                shutil.copyfile(tmp_pdf, part_path)
                os.replace(part_path, pdf_path)
            return pdf_name
        except Exception as e:
            current_app.logger.error(f'Не удалось подготовить просмотр {filename}: {e}', exc_info=True)
            return None


def _word_to_pdf(src_path, pdf_path):
    """False — Word на этой машине нет, нужно пробовать LibreOffice."""
    try:
        import pythoncom
        import win32com.client
    except ImportError:
        return False

    pythoncom.CoInitialize()
    word = None
    try:
        try:
            word = win32com.client.DispatchEx('Word.Application')
        except pythoncom.com_error:
            return False
        word.Visible = False
        word.DisplayAlerts = 0
        # Файлы присылают пользователи: макросы не выполнять (msoAutomationSecurityForceDisable).
        word.AutomationSecurity = 3
        # С паролем-заглушкой защищённый файл даёт ошибку, а не ждёт ввода в невидимом окне.
        document = word.Documents.Open(
            src_path, ConfirmConversions=False, ReadOnly=True, AddToRecentFiles=False, PasswordDocument='-')
        try:
            document.ExportAsFixedFormat(pdf_path, 17)  # wdExportFormatPDF
        finally:
            document.Close(SaveChanges=False)
        return True
    finally:
        if word is not None:
            try:
                word.Quit(SaveChanges=False)
            except Exception:
                pass
            word = None
        pythoncom.CoUninitialize()


def send_attachment(folder, filename, original_name):
    """Ответ с прикреплённым файлом. ?download=1 — скачивание, ?preview=1 —
    PDF-копия документа Word, иначе сам файл."""
    from flask import abort, request, send_from_directory

    original_name = original_name or filename
    if request.args.get('preview') == '1' and Path(filename).suffix.lower() in WORD_EXTENSIONS:
        if not os.path.isfile(os.path.join(folder, filename)):
            abort(404)
        pdf_name = word_preview(folder, filename)
        if not pdf_name:
            return 'Просмотр недоступен', 503
        return send_from_directory(folder, pdf_name, download_name=f'{Path(original_name).stem}.pdf')

    return send_from_directory(
        folder, filename, as_attachment=request.args.get('download') == '1', download_name=original_name)

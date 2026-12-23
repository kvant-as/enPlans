import os
import shutil
import uuid

from flask import current_app
from sqlalchemy import event as sa_event

from website.models import Direction, Event, EventFile
from common_models.timeutils import current_utc_time
from website.utils.office_pdf import preview_filename
from website import db

ALLOWED_TEO_EXTENSIONS = {'.pdf', '.doc', '.docx'}
MAX_TEO_FILES = 5

PERIOD_CODES = {'0001', '0002', '0003', '0004'}


def _ext(filename):
    return os.path.splitext(filename or '')[1].lower()


def check_disk_space(folder):
    """Проверяет, не превышен ли допустимый процент заполнения диска, на
    котором лежит папка с файлами ТЭО. Возвращает текст ошибки или None."""
    limit_percent = current_app.config.get('TEO_DISK_USAGE_LIMIT_PERCENT', 80)

    os.makedirs(folder, exist_ok=True)
    total, used, _free = shutil.disk_usage(folder)
    if total == 0:
        return None

    used_percent = used / total * 100
    if used_percent >= limit_percent:
        current_app.logger.warning(
            f'TEO upload blocked: disk usage {used_percent:.1f}% >= limit {limit_percent}% (folder={folder})'
        )
        return (
            f'Загрузка файлов ТЭО временно недоступна: диск сервера заполнен более чем на '
            f'{limit_percent}% ({used_percent:.0f}%). Обратитесь к администратору системы.'
        )

    return None


def validate_teo_file(file_storage):
    """Проверяет расширение, размер файла ТЭО и доступное место на диске.
    Возвращает текст ошибки или None, если файл допустим."""
    if not file_storage or not file_storage.filename:
        return 'Файл не выбран'

    if _ext(file_storage.filename) not in ALLOWED_TEO_EXTENSIONS:
        return f'Недопустимый формат файла «{file_storage.filename}». Разрешены: .doc, .docx, .pdf'

    max_size = current_app.config.get('TEO_MAX_FILE_SIZE', 20 * 1024 * 1024)
    file_storage.stream.seek(0, os.SEEK_END)
    size = file_storage.stream.tell()
    file_storage.stream.seek(0)
    if size > max_size:
        return f'Файл «{file_storage.filename}» слишком большой (максимум {max_size // (1024 * 1024)} МБ)'

    disk_error = check_disk_space(current_app.config['TEO_UPLOAD_FOLDER'])
    if disk_error:
        return disk_error

    return None


def add_teo_files(event, file_storages):
    """Добавляет мероприятию файлы ТЭО (не больше MAX_TEO_FILES всего).
    Сначала проверяются все файлы, потом сохраняются: ошибка в одном не
    оставляет на диске остальные."""
    files = [f for f in file_storages if f and f.filename]
    if not files:
        return

    # Блокировка строки — чтобы две одновременные загрузки не превысили лимит.
    db.session.query(Event.id).filter_by(id=event.id).with_for_update().one()
    attached = EventFile.query.filter_by(event_id=event.id).count()
    if attached + len(files) > MAX_TEO_FILES:
        raise ValueError(f'К мероприятию можно прикрепить не больше {MAX_TEO_FILES} файлов ТЭО '
                         f'(уже прикреплено: {attached}, выбрано: {len(files)})')

    for file_storage in files:
        error = validate_teo_file(file_storage)
        if error:
            raise ValueError(error)

    folder = current_app.config['TEO_UPLOAD_FOLDER']
    os.makedirs(folder, exist_ok=True)

    for file_storage in files:
        stored_name = f'{uuid.uuid4().hex}{_ext(file_storage.filename)}'
        file_storage.save(os.path.join(folder, stored_name))
        event.teo_files.append(EventFile(
            filename=stored_name, original_name=file_storage.filename[-400:], uploaded_at=current_utc_time()))


def copy_teo_file(src_filename):
    """Физически дублирует уже сохранённый файл ТЭО под новым сгенерированным
    именем — используется при снимке плана (create_plan_snapshot в
    utils/plans.py), чтобы у замороженной копии мероприятия было СВОЁ
    файловое имя: удаление файла у живого мероприятия удаляет его и с
    диска, и без собственной копии снимок молча лишился бы приложения.
    Возвращает новое имя файла
    (на диске, без исходного/отображаемого имени — то остаётся прежним)
    или None, если исходного файла не существует."""
    if not src_filename:
        return None

    folder = current_app.config['TEO_UPLOAD_FOLDER']
    src_path = os.path.join(folder, src_filename)
    if not os.path.isfile(src_path):
        return None

    new_filename = f'{uuid.uuid4().hex}{_ext(src_filename)}'
    shutil.copy2(src_path, os.path.join(folder, new_filename))
    return new_filename


def _remove_file(folder, filename):
    # Вместе с файлом удаляем и его PDF-копию для просмотра.
    for name in (filename, preview_filename(filename)):
        path = os.path.join(folder, name)
        try:
            if os.path.isfile(path):
                os.remove(path)
        except OSError as e:
            current_app.logger.warning(f'Не удалось удалить файл ТЭО {path}: {e}')


def find_directions_missing_teo(plan):
    """Возвращает список (code, name) направлений плана (Часть 2 и Часть 3,
    без периодных направлений 0001-0004), у которых ни одно мероприятие не
    имеет прикреплённого файла ТЭО."""
    directions = (
        db.session.query(Direction.code, Direction.name)
        .join(Event, Event.id_direction == Direction.id)
        .filter(
            Event.id_plan == plan.id,
            db.or_(Event.is_econom == True, Event.is_increase == True),
            Direction.code.notin_(PERIOD_CODES)
        )
        .distinct()
        .all()
    )

    missing = []
    for code, name in directions:
        has_teo = (
            db.session.query(Event.id)
            .join(Direction, Event.id_direction == Direction.id)
            .filter(
                Event.id_plan == plan.id,
                Direction.code == code,
                Event.teo_files.any()
            )
            .first()
        )
        if not has_teo:
            missing.append((code, name))

    return missing


_teo_cleanup_registered = False


def register_teo_cleanup_listeners():
    """Регистрирует удаление файла ТЭО с диска при удалении записи о нём —
    срабатывает независимо от того, как она удаляется: удаление
    одного файла, мероприятия или всего плана (каскады Plan.events и
    Event.teo_files — ORM удаляет каждую строку по отдельности,
    так что этот mapper-хук отрабатывает и тут), или удаление через
    админ-панель (eres-admin тоже делает db.session.delete(obj)). Централизует
    очистку файлов в одном месте вместо дублирования в каждом роуте.

    Mapper-события SQLAlchemy глобальны (не привязаны к конкретному Flask
    app), поэтому регистрация защищена от повторного вызова — иначе при
    повторном create_app() (например, в тестах) обработчик дублировался бы
    при каждом вызове."""
    global _teo_cleanup_registered
    if _teo_cleanup_registered:
        return
    _teo_cleanup_registered = True

    @sa_event.listens_for(EventFile, 'after_delete')
    def _delete_file_from_disk(mapper, connection, target):
        try:
            _remove_file(current_app.config['TEO_UPLOAD_FOLDER'], target.filename)
        except Exception as e:
            # Нет активного app-контекста или иная непредвиденная ошибка —
            # не должно ломать удаление самой записи в БД.
            try:
                current_app.logger.warning(f'Не удалось удалить файл ТЭО {target.filename}: {e}')
            except Exception:
                pass

"""Проверка сертификата ЭЦП (.cer): регистрация, подпись плана и решения.

Порядок: окно проверки (static/js/ecp-mock-modal.js) присылает файл,
check_certificate() читает его, сверяет срок, ФИО и УНП и сохраняет
отметку EcpCheck. Сама подпись забирает эту отметку (take_sign_check /
take_registration_check): без неё действие не выполняется, второй раз та
же отметка не сработает.

Чего эта проверка НЕ доказывает: файл .cer — открытая часть сертификата,
поэтому он не подтверждает, что у человека есть закрытый ключ, а подпись
удостоверяющего центра (СТБ 34.101.45) здесь не проверяется — библиотека
cryptography этот алгоритм не поддерживает. Для этого нужен плагин
криптопровайдера.
"""
import logging
import re
import warnings
from datetime import datetime, timedelta, timezone

from cryptography import x509
from cryptography.hazmat.primitives import hashes
from cryptography.x509.oid import NameOID
from flask import session

from common_models import current_utc_time

from . import db
from .models import EcpCheck

logger = logging.getLogger(__name__)

MAX_CERTIFICATE_SIZE = 64 * 1024
# Сколько времени после проверки действует отметка (одноразовая).
CHECK_TTL = timedelta(minutes=10)
SESSION_KEY = 'ecp_check_id'

CHECK_REQUIRED = 'Сначала пройдите проверку ЭЦП. Если вы её уже прошли, время вышло — повторите проверку.'

# Ветка OID Республики Беларусь — там лежат УНП и другие данные владельца.
BY_OID_PREFIX = '1.2.112.'
_UNP_RE = re.compile(r'(?<!\d)\d{9}(?!\d)')
_PATRONYMIC_RE = re.compile(r'(ВИЧ|ЬИЧ|МИЧ|ВНА|ЧНА|ШНА|ОГЛЫ|КЫЗЫ)$')


class CertificateError(Exception):
    """Сертификат не прошёл проверку; текст показывается пользователю."""


# ------------------------------------------------------ чтение сертификата

def _naive_utc(dt):
    return dt.astimezone(timezone.utc).replace(tzinfo=None)


def _der_strings(data, oid=None):
    """Пары (oid, текст) из произвольного DER. УНП в сертификате может
    лежать и в расширении с собственным OID, которое библиотека не
    разбирает, поэтому обходим структуру сами."""
    found, pos = [], 0
    while pos + 2 <= len(data):
        tag, length = data[pos], data[pos + 1]
        pos += 2
        if length & 0x80:
            size = length & 0x7F
            if not size or size > 4 or pos + size > len(data):
                break
            length = int.from_bytes(data[pos:pos + size], 'big')
            pos += size
        if pos + length > len(data):
            break
        value = data[pos:pos + length]
        pos += length
        if tag == 0x06:
            oid = _decode_oid(value)
        elif tag & 0x20 or tag == 0x04:
            found += _der_strings(value, oid)
        elif tag in (0x0C, 0x12, 0x13, 0x14, 0x16, 0x1A, 0x1E):
            encoding = 'utf-16-be' if tag == 0x1E else 'utf-8'
            found.append((oid, value.decode(encoding, 'ignore')))
    return found


def _decode_oid(data):
    numbers, value = [], 0
    for byte in data:
        value = (value << 7) | (byte & 0x7F)
        if not byte & 0x80:
            numbers.append(value)
            value = 0
    if not numbers:
        return None
    first = min(numbers[0] // 40, 2)
    return '.'.join(map(str, [first, numbers[0] - first * 40] + numbers[1:]))


def _find_unps(cert, subject):
    """УНП владельца: девятизначные числа из полей субъекта и из
    расширений с белорусскими OID. Издателя не смотрим — там УНП самого
    удостоверяющего центра."""
    texts = [str(a.value) for a in subject]
    try:
        for ext in cert.extensions:
            texts += [text for oid, text in _der_strings(ext.value.public_bytes(), ext.oid.dotted_string)
                      if (oid or '').startswith(BY_OID_PREFIX)]
    except Exception as exc:
        logger.warning('ЭЦП: расширения сертификата не разобраны: %s', type(exc).__name__)
    return set(_UNP_RE.findall('\n'.join(texts)))


def _log_certificate(cert):
    """ВРЕМЕННО, для отладки: все данные загруженного сертификата в консоль.
    В логе персональные данные — перед выкладкой на сервер удалить вместе
    с вызовом в read_certificate."""
    lines = ['', '=' * 20 + ' СЕРТИФИКАТ ЭЦП ' + '=' * 20]

    def add(label, get):
        # Белорусские алгоритмы библиотека знает не все: одно нечитаемое
        # поле не должно мешать ни остальным, ни самой проверке.
        try:
            lines.append(f'{label}: {get()}')
        except Exception as exc:
            lines.append(f'{label}: не прочитано ({type(exc).__name__}: {exc})')

    add('Серийный номер', lambda: format(cert.serial_number, 'X'))
    add('Версия', lambda: cert.version.name)
    add('Действует с (UTC)', lambda: cert.not_valid_before_utc)
    add('Действует по (UTC)', lambda: cert.not_valid_after_utc)
    add('Алгоритм подписи', lambda: cert.signature_algorithm_oid.dotted_string)
    add('Алгоритм ключа', lambda: cert.public_key_algorithm_oid.dotted_string)
    add('Отпечаток SHA-256', lambda: cert.fingerprint(hashes.SHA256()).hex())
    for title, get_name in (('Владелец', lambda: cert.subject), ('Издатель', lambda: cert.issuer)):
        lines.append(f'--- {title}')
        try:
            lines += [f'{a.oid.dotted_string} ({a.oid._name}): {a.value}' for a in get_name()]
        except Exception as exc:
            lines.append(f'не прочитано ({type(exc).__name__}: {exc})')
    lines.append('--- Расширения')
    try:
        for ext in cert.extensions:
            raw = ext.value.public_bytes()
            lines.append(f'{ext.oid.dotted_string} ({ext.oid._name}), критичное: {ext.critical}')
            lines += [f'    текст [{oid}]: {text}' for oid, text in _der_strings(raw, ext.oid.dotted_string)]
            if not isinstance(ext.value, x509.UnrecognizedExtension):
                lines.append(f'    значение: {ext.value}')
            lines.append(f'    hex: {raw.hex()}')
    except Exception as exc:
        lines.append(f'не прочитано ({type(exc).__name__}: {exc})')
    add('--- Найденные УНП', lambda: sorted(_find_unps(cert, cert.subject)) or 'нет')
    lines.append('=' * 56)
    logger.info('\n'.join(lines))


def read_certificate(file_storage):
    """Данные сертификата из загруженного файла или CertificateError."""
    raw = file_storage.read(MAX_CERTIFICATE_SIZE + 1)
    if not raw:
        raise CertificateError('Файл сертификата пуст.')
    if len(raw) > MAX_CERTIFICATE_SIZE:
        raise CertificateError('Файл слишком большой для сертификата. Выберите файл .cer.')

    try:
        if b'-----BEGIN CERTIFICATE-----' in raw:
            cert = x509.load_pem_x509_certificate(raw)
        else:
            cert = x509.load_der_x509_certificate(raw)
        # _log_certificate(cert)

        # У некоторых сертификатов CN длиннее 64 байт в UTF-8.
        # Ограничиваем фильтр чтением имён, сами значения не обрезаем.
        with warnings.catch_warnings():
            warnings.filterwarnings(
                'ignore',
                message=r"^Attribute's length must be >= 1 and <= 64, but it was [1-9]\d*$",
                category=UserWarning,
                module=rf"^{re.escape(__name__)}$",
            )
            subject = cert.subject
            issuer = cert.issuer

        def attr(oid):
            values = subject.get_attributes_for_oid(oid)
            return str(values[0].value).strip() if values else ''

        return {
            'serial_number': format(cert.serial_number, 'X'),
            'fingerprint': cert.fingerprint(hashes.SHA256()).hex(),
            'valid_from': _naive_utc(cert.not_valid_before_utc),
            'valid_to': _naive_utc(cert.not_valid_after_utc),
            'issuer': issuer.rfc4514_string(),
            'self_signed': issuer == subject,
            'common_name': attr(NameOID.COMMON_NAME),
            'surname': attr(NameOID.SURNAME),
            'given_name': attr(NameOID.GIVEN_NAME),
            'unps': _find_unps(cert, subject),
        }
    except Exception as exc:
        logger.info('ЭЦП: файл не разобран: %s', type(exc).__name__)
        raise CertificateError(
            'Не удалось разобрать файл — убедитесь, что это корректный файл сертификата (.cer).') from exc


# ---------------------------------------------------------------- сверка

def _words(text):
    return re.findall(r'[^\W\d_]+(?:-[^\W\d_]+)*', (text or '').upper().replace('Ё', 'Е'))


def _match_name(info, last_name, first_name, patronymic_name):
    """True — ФИО совпало, False — в сертификате другой человек, None —
    ФИО в сертификате нет (например, указано только название организации)."""
    last, first, patronymic = _words(last_name), _words(first_name), _words(patronymic_name)

    if info['surname']:
        if _words(info['surname']) != last:
            return False
        # Имя и отчество обычно лежат вместе в одном поле; если его нет —
        # берём из общего имени, а если и там пусто, хватает фамилии.
        given = _words(info['given_name']) or [w for w in _words(info['common_name']) if w not in last]
        if not given or (not info['given_name'] and not _looks_like_person(info['common_name'])):
            return True
    else:
        given = _words(info['common_name'])
        if not all(w in given for w in last) or not last:
            return False if _looks_like_person(info['common_name']) else None
        if not _looks_like_person(info['common_name']) and not all(w in given for w in first):
            # Фамилия встретилась в названии организации.
            return None

    if not first or not all(w in given for w in first):
        return False
    other_patronymic = [w for w in given if _PATRONYMIC_RE.search(w) and w not in last + first]
    return not (patronymic and other_patronymic and patronymic[-1] not in other_patronymic)


def _looks_like_person(common_name):
    words = _words(common_name)
    return 3 <= len(words) <= 4 and '"' not in common_name and bool(_PATRONYMIC_RE.search(words[-1]))


def _match_unp(info, organization):
    """True / False / None (сверить не с чем)."""
    unp = re.sub(r'\D', '', (organization.ynp if organization else None) or '')
    if len(unp) != 9 or not info['unps']:
        return None
    return unp in info['unps']


def check_certificate(file_storage, *, last_name, first_name, patronymic_name, organization,
                      user=None, plan=None):
    """Проверяет файл и сохраняет одноразовую отметку. Возвращает EcpCheck
    либо бросает CertificateError. Сам файл не сохраняется."""
    info = read_certificate(file_storage)

    now = datetime.now(timezone.utc).replace(tzinfo=None)
    if now < info['valid_from']:
        raise CertificateError('Срок действия сертификата ещё не наступил.')
    if now > info['valid_to']:
        raise CertificateError(f"Срок действия сертификата истёк {info['valid_to']:%d.%m.%Y}.")
    if info['self_signed']:
        raise CertificateError('Это самоподписанный или корневой сертификат. '
                               'Нужен личный сертификат, выданный удостоверяющим центром.')

    unp_matched = _match_unp(info, organization)
    if unp_matched is False:
        raise CertificateError('УНП в сертификате не совпадает с УНП вашей организации.')
    name_matched = _match_name(info, last_name, first_name, patronymic_name)
    if name_matched is False:
        raise CertificateError('ФИО в сертификате не совпадает с вашими данными.')
    if not unp_matched and not name_matched:
        raise CertificateError('Не удалось сверить сертификат: в нём не найдены ни ваши ФИО, '
                               'ни УНП вашей организации.')

    # Брошенные проверки (окно закрыли, подпись не поставили) не копим.
    created_at = current_utc_time()
    EcpCheck.query.filter(EcpCheck.used_at.is_(None), EcpCheck.created_at < created_at - timedelta(days=1)
                          ).delete(synchronize_session=False)

    owner = ' '.join(p for p in (info['surname'], info['given_name']) if p) or info['common_name']
    check = EcpCheck(
        user_id=user.id if user else None,
        plan_id=plan.id if plan else None,
        organization_id=organization.id if organization else None,
        person=person_key(last_name, first_name, patronymic_name),
        serial_number=info['serial_number'],
        fingerprint=info['fingerprint'],
        owner_name=owner[:500],
        owner_unp=re.sub(r'\D', '', organization.ynp) if unp_matched else None,
        issuer=info['issuer'][:1000],
        valid_from=info['valid_from'],
        valid_to=info['valid_to'],
        name_matched=bool(name_matched),
        unp_matched=bool(unp_matched),
        created_at=created_at,
    )
    db.session.add(check)
    db.session.commit()
    return check


def person_key(last_name, first_name, patronymic_name):
    return ' '.join(_words(' '.join(p or '' for p in (last_name, first_name, patronymic_name))))[:500]


def check_response(check):
    return {'valid': True, 'error': None, 'owner': check.owner_name,
            'valid_to': check.valid_to.strftime('%d.%m.%Y')}


# ------------------------------------------------------- отметка о проверке

def _take(query, action):
    """Забирает свежую неиспользованную отметку. Без commit: она гасится в
    одной транзакции с самим действием, и если действие не удалось,
    откатится вместе с ним. Блокировка строки — от двух запросов сразу."""
    check = (query.filter(EcpCheck.used_at.is_(None), EcpCheck.created_at >= current_utc_time() - CHECK_TTL)
             .order_by(EcpCheck.id.desc()).with_for_update().first())
    if check:
        check.used_at = current_utc_time()
        check.action = action
    return check


def take_sign_check(user, plan, action):
    """Отметка для подписи плана ('plan') или решения по нему ('decision')."""
    return _take(EcpCheck.query.filter_by(user_id=user.id, plan_id=plan.id), action)


def remember_registration_check(check):
    session[SESSION_KEY] = check.id


def take_registration_check(last_name, first_name, patronymic_name, organization_id):
    """Отметка для завершения регистрации: аккаунта ещё нет, поэтому она
    привязана к сессии и к тем ФИО и организации, которые проверялись."""
    check_id = session.get(SESSION_KEY)
    if not check_id:
        return None
    return _take(EcpCheck.query.filter_by(
        id=check_id, plan_id=None, organization_id=organization_id,
        person=person_key(last_name, first_name, patronymic_name)), 'registration')

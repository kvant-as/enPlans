"""Письма о событиях: что бывает, что можно выключить, кому отправить.

Выбор организации хранится в core (common_models.email_notices), меняет его
ответственный за кабинет на вкладке профиля «Уведомления». Код
подтверждения, восстановление пароля и приглашение администратора сюда не
входят: без них не войти, они уходят всегда (send_email напрямую).
"""
import threading
from datetime import timedelta

from flask import current_app, has_request_context, url_for
from sqlalchemy import event as sa_event
from sqlalchemy.orm import Session

from common_models import current_utc_time, db
from common_models.email_notices import (
    add_digest_item, claim_digest, drop_digest_items, get_mode, get_modes, organization_email,
)
from website.email import send_email
from website.models import Notification, Organization, PlanApprovalPath, User

# код: (название, пояснение, режим по умолчанию, доступные режимы)
NOTICES = {
    'plan_sign': ('Ждёт подписи', 'План или решение по плану направили сотруднику на подпись', 'on', ('on', 'off')),
    'plan_rework': ('Возврат на доработку', 'В плане нашли ошибки, план или решение вернули', 'on', ('on', 'off')),
    'plan_progress': ('Ход согласования', 'План утверждён, этап подтверждён или отменён администратором', 'on', ('on', 'off')),
    'plan_incoming': ('Новые планы на рассмотрение', 'План другой организации дошёл до вас', 'daily', ('on', 'daily', 'off')),
    'email_changed': ('Смена почты', 'Письмо на прежний адрес о том, что почту изменили', 'on', ('on', 'off')),
    'account_deleted': ('Удаление аккаунта', 'Подтверждение, что аккаунт удалён', 'on', ('on', 'off')),
}
DIGEST_HOUR = 9
DIGEST_LIST_MAX = 30


def is_reviewer(org):
    """Организация рассматривает чужие планы (согласует или утверждает)."""
    return bool(org and (org.is_coordinator or org.is_approver or org.is_region_management or org.is_energy_department))


def notice_groups(org):
    """Данные вкладки «Уведомления»."""
    modes = get_modes(org.id)
    layout = [('Планы', ['plan_sign', 'plan_rework', 'plan_progress'])]
    if is_reviewer(org):
        layout.insert(0, ('Рассмотрение планов', ['plan_incoming']))
    layout.append(('Учётная запись', ['email_changed', 'account_deleted']))
    return [{
        'title': title,
        'items': [{
            'code': code, 'title': NOTICES[code][0], 'hint': NOTICES[code][1],
            'mode': modes.get(code, NOTICES[code][2]), 'default': NOTICES[code][2],
            'has_daily': 'daily' in NOTICES[code][3],
        } for code in codes],
    } for title, codes in layout]


def notice_mode(organization_id, code):
    return get_mode(organization_id, code, NOTICES[code][2])


def _plan_url(plan):
    if not has_request_context():
        return None
    return url_for('plan_bp.plan_actions', token=plan.token, _external=True)


def _email_after_commit(*args, **kwargs):
    """Письмо уйдёт, только если изменения действительно сохранились."""
    db.session().info.setdefault('emails', []).append((args, kwargs))


@sa_event.listens_for(Session, 'after_commit')
def _send_collected(session):
    # Событие приходит и для вложенной транзакции (_safely) — ждём настоящую.
    if session.in_nested_transaction():
        return
    for args, kwargs in session.info.pop('emails', ()):
        try:
            send_email(*args, **kwargs)
        except Exception as e:
            current_app.logger.error(f'Письмо не поставлено в очередь: {e}')


@sa_event.listens_for(Session, 'after_rollback')
def _forget_collected(session):
    if session.in_nested_transaction():
        return
    session.info.pop('emails', None)


def _safely(action):
    """Почта не должна мешать работе с планом: ошибку пишем в лог, а
    вложенная транзакция не даёт ей испортить сохранение самого плана."""
    try:
        with db.session.begin_nested():
            action()
    except Exception as e:
        current_app.logger.error(f'Не удалось подготовить письмо: {e}', exc_info=True)


def notify(user_id, message, code, plan):
    """Уведомление в «колокольчик» и, если не выключено, письмо. У сотрудников
    своей почты обычно нет — тогда на почту организации, с указанием кому."""
    db.session.add(Notification(user_id=user_id, message=message, created_at=current_utc_time()))

    def email():
        user = db.session.get(User, user_id)
        if not user or notice_mode(user.organization_id, code) == 'off':
            return
        address = user.email or (organization_email(user.organization_id) if user.organization_id else None)
        if not address:
            return
        _email_after_commit({
            'text': message,
            'details': [
                ('Организация', plan.organization.full_name if plan.organization else None),
                ('Кому', None if user.email else user.full_name),
            ],
            'url': _plan_url(plan), 'button': 'Открыть план',
        }, address, code)

    _safely(email)


def notify_incoming(plan):
    """План дошёл до следующей организации маршрута — сообщаем ей: сразу или
    строкой в общем письме, которое уходит раз в день."""
    def email():
        external = PlanApprovalPath.query.filter_by(plan_id=plan.id, is_internal=False)
        cycle = external.with_entities(db.func.max(PlanApprovalPath.cycle)).scalar()
        steps = external.filter_by(cycle=cycle).order_by(PlanApprovalPath.step_order).all()
        current = next((i for i, s in enumerate(steps) if not s.is_viewed), None)
        if current is None:
            return
        org_id = steps[current].organization_id
        # Та же организация стоит на двух этапах подряд — план уже у неё.
        if current and steps[current - 1].organization_id == org_id:
            return
        mode = notice_mode(org_id, 'plan_incoming')
        if mode == 'off':
            return
        author = plan.organization.full_name if plan.organization else 'Организация не указана'
        url = _plan_url(plan)
        if mode == 'daily':
            ref = f'plan:{plan.id}'
            # План вернули и прислали снова до отправки письма — считаем один раз.
            drop_digest_items('plan_incoming', ref=ref, organization_id=org_id)
            add_digest_item(org_id, 'plan_incoming', f'{author}, план на {plan.year} год', url, ref=ref)
            return
        address = organization_email(org_id)
        if address:
            _email_after_commit({
                'text': f'На рассмотрение поступил план на {plan.year} год',
                'details': [('Организация', author)],
                'url': url, 'button': 'Открыть план',
            }, address, 'plan_incoming')

    _safely(email)


def forget_incoming(plan):
    """Отправку отменили: из общего письма план убираем."""
    _safely(lambda: drop_digest_items('plan_incoming', ref=f'plan:{plan.id}'))


def plans_count(n):
    if n % 10 == 1 and n % 100 != 11:
        return f'{n} план'
    if n % 10 in (2, 3, 4) and n % 100 not in (12, 13, 14):
        return f'{n} плана'
    return f'{n} планов'


def digest_due(now):
    """Последний наступивший срок общего письма: 9:00 рабочего дня."""
    due = now.replace(hour=DIGEST_HOUR, minute=0, second=0, microsecond=0)
    if now < due:
        due -= timedelta(days=1)
    while due.weekday() >= 5:
        due -= timedelta(days=1)
    return due


def send_digests(now=None):
    """Рассылает общие письма, срок которых наступил."""
    for (org_id, code), items in claim_digest(digest_due(now or current_utc_time())).items():
        if notice_mode(org_id, code) == 'off':
            continue
        address = organization_email(org_id)
        if not address:
            continue
        org = db.session.get(Organization, org_id)
        count = plans_count(len(items))
        try:
            send_email({
                'text': f'На рассмотрение поступило: {count}',
                'details': [('Кому', org.full_name if org else None)],
                'items': items[:DIGEST_LIST_MAX], 'more': max(0, len(items) - DIGEST_LIST_MAX),
            }, address, code, subject=f'Новые планы на рассмотрение ({len(items)}) — EnPlans')
        except Exception as e:
            current_app.logger.error(f'Общее письмо организации {org_id} не отправлено: {e}')


def start_digest_worker(app):
    """Фоновая проверка раз в 5 минут. Запускается с первым запросом к сайту,
    поэтому команды flask (миграции и т.п.) писем не рассылают."""
    started = threading.Event()
    lock = threading.Lock()

    def loop():
        while True:
            with app.app_context():
                try:
                    send_digests()
                except Exception as e:
                    db.session.rollback()
                    app.logger.error(f'Общие письма о планах не отправлены: {e}')
                finally:
                    db.session.remove()
            threading.Event().wait(300)

    @app.before_request
    def _start_once():
        if started.is_set():
            return
        with lock:
            if not started.is_set():
                started.set()
                threading.Thread(target=loop, daemon=True, name='email-digest').start()

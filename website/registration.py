"""Этапы регистрации после подтверждения почты: /param/<этап>.

Каждый этап — отдельная страница. Введённое проверяется на сервере и
складывается в черновик (session), аккаунт создаётся только на последнем
этапе, после ЭЦП (website.user.add_param). Следующий этап не открыть, пока
не заполнены предыдущие.
"""
from flask import session
from flask_login import current_user

from website.models import Organization
from website.user import (
    FIELD_LABELS, ORGANIZATION_TAKEN, organization_taken, parse_and_validate_phones, pending_registration,
)

STEPS = {
    'personal': 'Личные',
    'role': 'Роль',
    'profile': 'Профиль',
    'organization': 'Организация',
    'ecp': 'ЭЦП',
}

ENTITY_TYPES = {
    'respondent': {
        'title': 'Организация-разработчик',
        'subtitle': 'Юридическое лицо, создающее, редактирующее и направляющее планы на согласование',
    },
    'auditor': {
        'title': 'Согласовывающая организация',
        'subtitle': 'Проверяющее юридическое лицо, по результатам рассмотрения которого документ согласовывается либо не согласовывается',
    },
    'approver': {
        'title': 'Утверждающая организация',
        'subtitle': 'Проверяющее юридическое лицо, по результатам рассмотрения которого документ утверждается',
    },
}

# Роль регистрирующегося внутри организации (коды — core.roles, названия те же,
# что в cabinet_bp.ORG_ROLE_LABELS).
ORG_ROLES = {
    'executor': {
        'title': 'Исполнитель',
        'subtitle': 'Создаёт и заполняет планы, проверяет поступившие, направляет их на подпись',
    },
    'dept_head': {
        'title': 'Руководитель структурного подразделения',
        'subtitle': 'Выполняет функции исполнителя и может подписывать планы ЭЦП',
    },
    'org_head_deputy': {
        'title': 'Заместитель руководителя организации',
        'subtitle': 'Подписывает и утверждает планы, подготовленные сотрудниками',
    },
    'org_head': {
        'title': 'Руководитель организации',
        'subtitle': 'Подписывает и утверждает планы, обновляет данные организации из ЕГР',
    },
}

# Те же пределы, что maxlength в param_personal.html.
MAX_LENGTH = {'last_name': 15, 'first_name': 15, 'patronymic_name': 15, 'post': 35}

SESSION_KEY = 'registration_draft'


def _owner():
    if current_user.is_authenticated:
        return f'user:{current_user.id}'
    return (pending_registration() or {}).get('email')


def get_draft():
    """Черновик текущего регистрирующегося. Чужой (в этом же браузере начали
    регистрацию на другую почту или вошёл другой человек) не отдаём."""
    draft = session.get(SESSION_KEY) or {}
    return dict(draft) if draft.get('owner') == _owner() else {'owner': _owner()}


def _save(draft):
    session[SESSION_KEY] = draft


def clear_draft():
    session.pop(SESSION_KEY, None)


def forget_organization():
    """Организация больше не подходит — вернёт на этап её выбора."""
    draft = get_draft()
    draft.pop('organization_id', None)
    _save(draft)


def current_step(draft):
    """Первый незаполненный этап."""
    if not draft.get('telephone'):
        return 'personal'
    if draft.get('org_role') not in ORG_ROLES:
        return 'role'
    if not draft.get('entity_type'):
        return 'profile'
    if not draft.get('organization_id'):
        return 'organization'
    return 'ecp'


def is_open(step, draft):
    names = list(STEPS)
    return names.index(step) <= names.index(current_step(draft))


def next_step(step):
    names = list(STEPS)
    return names[names.index(step) + 1]


def save_step(step, form):
    """Проверяет и сохраняет этап. Возвращает текст ошибки или None."""
    draft = get_draft()

    if step == 'personal':
        values = {name: (form.get(name) or '').strip() for name in MAX_LENGTH}
        for name, value in values.items():
            if not value:
                return f'Поле "{FIELD_LABELS[name]}" обязательно для заполнения!'
            if len(value) > MAX_LENGTH[name]:
                return f'Поле "{FIELD_LABELS[name]}" — не длиннее {MAX_LENGTH[name]} символов'
        values['telephone'], error = parse_and_validate_phones(form.get('telephone'))
        if error:
            return error
        draft.update(values)

    elif step == 'role':
        org_role = form.get('org_role')
        if org_role not in ORG_ROLES:
            return 'Выберите вашу роль в организации'
        draft['org_role'] = org_role

    elif step == 'profile':
        entity_type = form.get('entity_type')
        if entity_type not in ENTITY_TYPES:
            return 'Выберите профиль организации'
        if entity_type != draft.get('entity_type'):
            # Список организаций зависит от профиля.
            draft.pop('organization_id', None)
        draft['entity_type'] = entity_type

    elif step == 'organization':
        raw_id = form.get('organization_id') or ''
        organization = (Organization.query.filter_by(id=int(raw_id), is_active=True).first()
                        if raw_id.isdecimal() else None)
        if not organization:
            return 'Выберите организацию из списка'
        user = current_user if current_user.is_authenticated else None
        if organization_taken(organization.id, user):
            return ORGANIZATION_TAKEN
        draft['organization_id'] = organization.id

    _save(draft)
    return None

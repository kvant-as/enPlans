from functools import wraps
from flask import (
    Blueprint, current_app, jsonify, render_template, request, flash, redirect, session,
    url_for
)

from flask_login import (
    login_user, logout_user, current_user,
    login_required, LoginManager
)

from sqlalchemy import func
from werkzeug.security import check_password_hash
from website.user import send_email

from itsdangerous import URLSafeTimedSerializer
from datetime import datetime, timedelta

from common_models import current_utc_time, get_current_application_id

from .. import db
from ..models import Plan, User
from website.sessions import create_session_token, set_session_cookie, clear_session_cookie


auth = Blueprint('auth', __name__)
login_manager = LoginManager()


def login_or_registration_required(f):
    """Вошедший пользователь ИЛИ посетитель с черновиком регистрации, у
    которого почта уже подтверждена (website.user.pending_registration) —
    аккаунта у него ещё нет, он создаётся на последнем шаге /param (ЭЦП)."""
    @wraps(f)
    def decorated_function(*args, **kwargs):
        from ..user import pending_registration
        if current_user.is_authenticated or pending_registration():
            return f(*args, **kwargs)
        if request.headers.get('X-Requested-With') == 'XMLHttpRequest' or request.path.startswith('/api'):
            return jsonify({'error': 'Необходима авторизация'}), 401
        flash('Необходима авторизация', 'error')
        return redirect(url_for('auth.login'))
    return decorated_function

def user_without_param():
    def decorator(f):
        @wraps(f)
        def decorated_function(*args, **kwargs):
            if not current_user.is_authenticated:
                flash("Необходима авторизация", "error")
                return redirect(url_for('auth.login'))
            
            has_required_fields = (
                current_user.last_name and
                current_user.first_name and
                current_user.telephone
            )
            
            has_entity = (
                current_user.organization_id
            )
            
            if has_required_fields and has_entity:
                return redirect(url_for('views.profile'))
            
            return f(*args, **kwargs)
        return decorated_function
    return decorator

def user_with_all_params():
    def decorator(f):
        @wraps(f)
        def decorated_function(*args, **kwargs):
            if not current_user.is_authenticated:
                flash("Необходима авторизация", "error")
                return redirect(url_for('auth.login'))

            all_required_filled = (
                current_user.last_name and
                current_user.first_name and
                current_user.telephone
            )
            
            if not all_required_filled:
                # Сотрудник, приглашённый руководителем (views.invite_employee),
                # приходит сюда уже с organization_id/org_role/ФИО/должностью —
                # не хватает только телефона. Полный визард /param (повторный
                # выбор роли в системе и организации) для него не нужен и
                # вводит в заблуждение — просит то, что уже заполнено.
                if current_user.organization_id:
                    flash("Укажите номер телефона", "error")
                    return redirect(url_for('auth.complete_profile'))
                flash("Заполните обязательные данные: ФИО и телефон", "error")
                return redirect(url_for('auth.param'))
            
            entity_fields = [
                current_user.organization_id
            ]
            
            filled_entities = [field for field in entity_fields if field is not None]

            # Техподдержка (common_models.assistant) работает с обращениями
            # всех пользователей и в организации не состоит.
            if len(filled_entities) == 0 and current_user.is_support:
                return f(*args, **kwargs)

            if len(filled_entities) == 0:
                flash("Необходимо выбрать Организация", "error")
                return redirect(url_for('auth.param'))
            
            if len(filled_entities) > 1:
                flash("Можно выбрать только одну принадлежность", "error")
                return redirect(url_for('auth.param'))
            
            return f(*args, **kwargs)
        return decorated_function
    return decorator

@auth.route('/login', methods=['GET', 'POST'])
def login():
    if request.method == 'POST':
        identifier = (request.form.get('login') or request.form.get('email') or '').strip()
        password = request.form.get('password')

        if identifier and password:
            # Вход по логину (сотрудники, созданные ответственным за кабинет)
            # или по email (учётная запись организации). Аккаунт привязан к
            # приложению — ищем только «свой».
            column = User.email if '@' in identifier else User.login
            user = User.query.filter(
                func.lower(column) == identifier.lower(),
                User.application_id == get_current_application_id()
            ).first()
            if user and user.password and check_password_hash(user.password, password):
                if user.is_active is False:
                    flash('Учётная запись деактивирована. Обратитесь к ответственному за кабинет вашей организации', 'error')
                    return render_template('login.html', current_user=current_user)
                login_user(user)
                token = create_session_token(user)
                if (
                    not user.last_name or
                    not user.first_name or
                    not user.telephone
                ):
                    flash("Необходимо заполнить обязательные параметры", "error")
                    # Сотрудник, приглашённый руководителем (у него уже есть
                    # organization_id), идёт на лёгкий complete_profile —
                    # не нужно повторно выбирать Профиль организации и
                    # организацию, см. ту же развилку в user_with_all_params().
                    target = 'auth.complete_profile' if user.organization_id else 'auth.param'
                    return set_session_cookie(redirect(url_for(target)), token)
                flash('Авторизация прошла успешно', 'success')
                return set_session_cookie(redirect(url_for('views.profile')), token)
            else:
                flash('Неправильный логин или пароль', 'error')
        else:
            flash('Введите данные для авторизации', 'error')
        return render_template(
            'login.html',
            current_user=current_user
        )

    return render_template(
        'login.html',
        current_user=current_user
    )

@auth.route('/sign', methods=['POST', 'GET'])
def sign():
    if request.method == 'GET':
        return render_template('sign.html')
    elif request.method == 'POST':
        email = request.form.get('email')
        password1 = request.form.get('password1')
        password2 = request.form.get('password2')
        from ..user import sign_def
        return sign_def(email, password1, password2)

@auth.route('/code', methods=['POST', 'GET'])
def code():
    if request.method == 'GET':
        return render_template('code.html', email=(session.get('temp_user') or {}).get('email'))
    elif request.method == 'POST':
        from ..user import activate_account
    return activate_account()

@auth.route('/resend-code', methods=['POST'])
def resend_code():
    from ..user import send_activation_email
    try:
        # send_activation_email сам генерирует код и кладёт в сессию его
        # ХЭШ (раньше здесь генерировался ещё один код и открытым текстом
        # клался в сессию — тут же перезаписывался вторым).
        email = session.get('temp_user', {}).get('email')
        if email:
            send_activation_email(email)
            flash('Новый код подтверждения отправлен на вашу почту', 'success')
        else:
            flash('Ошибка: email не найден', 'error')
    except Exception as e:
        flash(f'Ошибка при отправке кода: {str(e)}', 'error')
    
    return redirect(url_for('auth.code'))

@auth.route('/param')
@login_or_registration_required
def param():
    """Открывает тот этап регистрации, на котором остановились."""
    from ..registration import current_step, get_draft
    return redirect(url_for('auth.param_step', step=current_step(get_draft())))

@auth.route('/param/<any(personal, role, profile, organization, ecp):step>', methods=['GET', 'POST'])
@login_or_registration_required
def param_step(step):
    """Этапы регистрации, у каждого своя страница — см. website/registration.py."""
    from ..models import Organization
    from ..registration import ENTITY_TYPES, ORG_ROLES, STEPS, get_draft, is_open, next_step, save_step

    draft = get_draft()
    if not is_open(step, draft):
        flash('Сначала заполните предыдущие этапы', 'error')
        return redirect(url_for('auth.param'))

    if request.method == 'GET':
        organization_id = draft.get('organization_id')
        return render_template(
            f'param_{step}.html', step=step, steps=STEPS, draft=draft, entity_types=ENTITY_TYPES,
            org_roles=ORG_ROLES,
            organization=db.session.get(Organization, organization_id) if organization_id else None,
        )

    if step == 'ecp':
        from ..user import add_param
        return add_param(
            draft['first_name'], draft['last_name'], draft['patronymic_name'], draft['telephone'],
            draft['organization_id'], draft['entity_type'], draft['post'], draft['org_role'],
        )

    error = save_step(step, request.form)
    if error:
        flash(error, 'error')
        return redirect(url_for('auth.param_step', step=step))
    return redirect(url_for('auth.param_step', step=next_step(step)))

@auth.route('/complete-profile', methods=['GET', 'POST'])
@login_required
def complete_profile():
    """Лёгкий аналог /param для сотрудника, приглашённого руководителем
    (views.invite_employee) — у него уже есть organization_id/org_role
    (организатор указал только email и роль), а ФИО/должность/телефон
    сотрудник вводит сам, здесь. Полный визард /param (с повторным выбором
    роли в системе и поиском организации — она уже привязана) тут не нужен."""
    if request.method == 'GET':
        return render_template('complete_profile.html')

    first_name = (request.form.get('first_name') or '').strip()
    last_name = (request.form.get('last_name') or '').strip()
    patronymic_name = (request.form.get('patronymic_name') or '').strip()
    post = (request.form.get('post') or '').strip()
    telephone = request.form.get('telephone')

    required = {'Фамилия': last_name, 'Имя': first_name, 'Отчество': patronymic_name, 'Должность': post}
    for label, value in required.items():
        if not value:
            flash(f'Поле "{label}" обязательно для заполнения!', 'error')
            return redirect(url_for('auth.complete_profile'))

    from ..user import parse_and_validate_phones
    normalized_telephone, phone_error = parse_and_validate_phones(telephone)
    if phone_error:
        flash(phone_error, 'error')
        return redirect(url_for('auth.complete_profile'))

    current_user.first_name = first_name
    current_user.last_name = last_name
    current_user.patronymic_name = patronymic_name
    current_user.post = post
    current_user.telephone = normalized_telephone
    # Приглашённый руководителем сотрудник сам никогда не проходит ЭЦП
    # (см. website/registration.py — полный визард с проверкой сертификата
    # тут не нужен, organization_id уже проставлен views.invite_employee),
    # но доверие к нему наследуется от организации: она уже занята
    # верифицированным аккаунтом (самим руководителем), иначе этого
    # приглашения не могло бы случиться. Поэтому верифицируем и его сразу
    # по заполнении персональных данных.
    current_user.is_verified = True
    db.session.commit()
    flash('Данные успешно сохранены!', 'success')
    return redirect(url_for('views.profile'))

@auth.route('/verify-certificate', methods=['POST'])
@login_or_registration_required
def verify_certificate_route():
    """Проверка сертификата ЭЦП на последнем этапе регистрации
    (param_ecp.html). Сверяется с ФИО и организацией из черновика — с ними
    же создаётся аккаунт, см. ecp.take_registration_check."""
    from ..ecp import CertificateError, check_certificate, check_response, remember_registration_check
    from ..models import Organization
    from ..registration import get_draft
    cert_file = request.files.get('certificate')
    if not cert_file or not cert_file.filename:
        return jsonify({'valid': False, 'error': 'Файл сертификата не передан'}), 400

    draft = get_draft()
    org_id = draft.get('organization_id')
    organization = Organization.query.filter_by(id=org_id, is_active=True).first() if org_id else None
    if not organization:
        return jsonify({'valid': False, 'error': 'Сначала выберите организацию'}), 400

    try:
        check = check_certificate(
            cert_file,
            last_name=draft.get('last_name'),
            first_name=draft.get('first_name'),
            patronymic_name=draft.get('patronymic_name'),
            organization=organization,
            user=current_user if current_user.is_authenticated else None,
        )
    except CertificateError as exc:
        return jsonify({'valid': False, 'error': str(exc)})
    remember_registration_check(check)
    return jsonify(check_response(check))

@auth.route('/edit-param', methods=['POST'])
def edit_param():
    first_name = request.form.get('first_name')
    last_name = request.form.get('last_name')
    patronymic_name = request.form.get('patronymic_name')
    telephone = request.form.get('telephone')
    post = request.form.get('post')

    if not post or not post.strip():
        flash('Поле "Должность" обязательно для заполнения!', 'error')
        return redirect(url_for('views.profile'))

    from ..user import parse_and_validate_phones
    normalized_telephone, phone_error = parse_and_validate_phones(telephone)
    if phone_error:
        flash(phone_error, 'error')
        return redirect(url_for('views.profile'))

    current_user.first_name = first_name
    current_user.last_name = last_name
    current_user.patronymic_name = patronymic_name
    current_user.telephone = normalized_telephone
    current_user.post = post
    db.session.commit()

    flash('Изменения внесены!', 'success')
    return redirect(url_for('views.profile'))  #request.referrer or 

@auth.route('/logout')
@login_required
def logout():
    logout_user()
    flash('Выполнен выход из аккаунта', 'success')
    return clear_session_cookie(redirect(url_for('auth.login')))

def has_own_drafts(user):
    # При удалении создателя ORM каскадно удаляет его планы и вложения.
    return Plan.query.filter_by(user_id=user.id, is_draft=True).first() is not None


def email_successors(user, *, lock=False):
    """Есть ли другие сотрудники и кому можно передать общую почту."""
    if not user.organization_id or not user.email or user.is_admin:
        return False, []
    query = User.query.filter(
        User.application_id == get_current_application_id(),
        User.organization_id == user.organization_id,
        User.id != user.id,
        User.org_role.isnot(None),
    ).order_by(User.id)
    if lock:
        query = query.populate_existing().with_for_update()
    others = query.all()
    return bool(others), [u for u in others if u.is_active and u.is_cabinet_owner and not u.email]


@auth.route('/delete-profile', methods=['POST'])
@login_required
def delete_account():
    user = User.query.filter_by(
        id=current_user.id, application_id=get_current_application_id(), is_active=True
    ).populate_existing().with_for_update().first_or_404()
    confirm_email = request.form.get('confirm_email')

    if not user.email:
        flash('Учётную запись сотрудника деактивирует ответственный за кабинет', 'error')
        return redirect(url_for('views.profile'))

    if not confirm_email or confirm_email != user.email:
        flash('Неверный email для подтверждения', 'error')
        return redirect(url_for('views.profile'))
    
    if user.is_admin or user.has_auditor_access:
        flash('Пользователь с вашим статусом не может удалить аккаунт', 'error')
        return redirect(url_for('views.profile'))
    
    has_active_plans = Plan.query.filter(
        Plan.user_id == user.id,
        (Plan.is_sent == True) | (Plan.is_approved == True) | (Plan.is_error == True)
    ).first()
    
    if has_active_plans:
        flash('Невозможно удалить аккаунт. У вас есть отправленные, утвержденные планы или планы с ошибками', 'error')
        return redirect(url_for('views.profile'))

    try:
        user_email = user.email
        from website.utils.notices import notice_mode
        email_wanted = notice_mode(user.organization_id, 'account_deleted') != 'off'
        
        has_others, successors = email_successors(user, lock=True)
        if has_others:
            if has_own_drafts(user):
                db.session.rollback()
                flash('Удаление невозможно, пока у вас есть черновики планов.', 'error')
                return redirect(url_for('views.profile'))
            recipient_id = request.form.get('email_successor', type=int)
            recipient = next((u for u in successors if u.id == recipient_id), None)
            if not recipient:
                db.session.rollback()
                flash('Сначала назначьте и выберите другого ответственного за кабинет для передачи почты.', 'error')
                return redirect(url_for('views.profile'))
            # Освобождаем уникальный адрес внутри той же транзакции.
            user.email = None
            db.session.flush()
            recipient.email = user_email
            recipient.reset_password_token = None
            recipient.reset_password_expires = None

        elif request.form.get('email_successor'):
            db.session.rollback()
            flash('Список сотрудников изменился. Обновите профиль и повторите попытку.', 'error')
            return redirect(url_for('views.profile'))

        db.session.delete(user)
        db.session.commit()
    except Exception:
        db.session.rollback()
        flash('Не удалось удалить аккаунт. Почта не передана.', 'error')
        return redirect(url_for('views.profile'))

    if email_wanted:
        try:
            send_email(
                recipient_email=user_email,
                message=('Аккаунт прежнего владельца почты удалён. Почта организации передана другому ответственному за кабинет.'
                         if has_others else 'Ваш аккаунт был успешно удалён.'),
                email_type="notification"
            )
        except Exception:
            current_app.logger.warning('Не удалось отправить уведомление об удалении аккаунта')
    logout_user()
    flash('Аккаунт удалён. Почта организации передана.' if has_others else 'Аккаунт удалён.', 'success')
    return clear_session_cookie(redirect(url_for('auth.login')))
    
@auth.route('/forgot-password', methods=['GET', 'POST'])
def forgot_password():
    if request.method == 'GET':
        return render_template('forgot_password.html')
    
    elif request.method == 'POST':
        email = request.form.get('email')
        user = User.query.filter(
            func.lower(User.email) == func.lower(email),
            User.application_id == get_current_application_id()
        ).first()

        if user and user.is_active is not False:
            serializer = URLSafeTimedSerializer(current_app.config['SECRET_KEY'])
            token = serializer.dumps(email, salt='password-reset-salt')

            user.reset_password_token = token
            user.reset_password_expires = datetime.utcnow() + timedelta(hours=1)
            db.session.commit()
            
            reset_url = url_for('auth.reset_password', token=token, _external=True)
            
            send_email(reset_url, email, 'reset_link')
     
        flash('Если email зарегистрирован, на него будет отправлена ссылка для сброса пароля. Сотрудникам пароль сбрасывает ответственный за кабинет', 'success')
        return redirect(url_for('auth.forgot_password'))
    
@auth.route('/reset-password/<token>', methods=['GET', 'POST'])
def reset_password(token):
    if request.method == 'GET':
        user = User.query.filter_by(reset_password_token=token).first()
        
        if not user:
            flash('Ссылка для сброса пароля недействительна', 'error')
            return redirect(url_for('auth.forgot_password'))
        
        if user.reset_password_expires < datetime.utcnow():
            flash('Ссылка для сброса пароля устарела. Запросите новую', 'error')
            return redirect(url_for('auth.forgot_password'))
        
        return render_template('reset_password.html', token=token)
    
    elif request.method == 'POST':
        password = request.form.get('password')
        confirm_password = request.form.get('password1')
        token_from_form = request.form.get('token')
        
        if token != token_from_form:
            flash('Неверный токен сброса пароля', 'error')
            return redirect(url_for('auth.forgot_password'))
        
        if password != confirm_password:
            flash('Пароли не совпадают', 'error')
            return redirect(url_for('auth.reset_password', token=token))

        user = User.query.filter_by(reset_password_token=token).first()
        
        if not user:
            flash('Ссылка для сброса пароля недействительна', 'error')
            return redirect(url_for('auth.forgot_password'))
        
        if user.reset_password_expires < datetime.utcnow():
            flash('Ссылка для сброса пароля устарела, запросите новую', 'error')
            return redirect(url_for('auth.forgot_password'))
        try:
            from werkzeug.security import generate_password_hash
            user.password = generate_password_hash(password)
            user.reset_password_token = None
            user.reset_password_expires = None
            db.session.commit()
            
            flash('Пароль успешно изменен. Теперь вы можете войти с новым паролем', 'success')
            return redirect(url_for('auth.login'))
            
        except Exception as e:
            db.session.rollback()
            flash('Произошла ошибка при изменении пароля. Попробуйте еще раз', 'error')
            return redirect(url_for('auth.reset_password', token=token))
        
@auth.route('/change-email', methods=['GET', 'POST'])
@login_required
def change_email():
    # У организации одна почта — та, что указана при регистрации с ЭЦП.
    # Сотрудники, созданные ответственным за кабинет, почту не указывают.
    if not current_user.email:
        flash('Почта есть только у учётной записи организации', 'error')
        return redirect(url_for('views.profile'))

    if request.method == 'GET':
        return render_template('edit_email.html')
    
    elif request.method == 'POST':
        code = request.form.get('code')
        
        if code:
            new_email = session.get('new_email')
            stored_code = session.get('email_confirmation_code')
            expires = session.get('email_confirmation_expires')
            
            if not new_email or not stored_code:
                flash('Сессия истекла. Попробуйте снова', 'error')
                return redirect(url_for('auth.change_email'))
            
            if expires:
                expires_dt = datetime.fromisoformat(expires)
                if datetime.utcnow() > expires_dt:
                    session.pop('new_email', None)
                    session.pop('email_confirmation_code', None)
                    session.pop('email_confirmation_expires', None)
                    flash('Код подтверждения истек. Запросите новый', 'error')
                    return redirect(url_for('auth.change_email'))
            
            if code != stored_code:
                flash('Неверный код подтверждения', 'error')
                return redirect(url_for('auth.change_email'))
            
            try:
                old_email = current_user.email
                current_user.email = new_email
                
                session.pop('new_email', None)
                session.pop('email_confirmation_code', None)
                session.pop('email_confirmation_expires', None)
                
                db.session.commit()
                
                try:
                    from website.utils.notices import notice_mode
                    if notice_mode(current_user.organization_id, 'email_changed') != 'off':
                        send_email(
                            recipient_email=old_email,
                            message=f'Ваш email был изменен на {new_email}',
                            email_type="notification"
                        )
                except Exception as e:
                    current_app.logger.warning(f"Could not send notification to old email: {str(e)}")
                
                flash('Email успешно изменен', 'success')
                return redirect(url_for('views.profile'))
                
            except Exception as e:
                db.session.rollback()
                current_app.logger.error(f"Error changing email: {str(e)}")
                flash('Произошла ошибка при изменении email', 'error')
                return redirect(url_for('auth.change_email'))
        
        else:
            new_email = request.form.get('new_email')
            password = request.form.get('password')
            
            if not new_email or not password:
                flash('Заполните все поля', 'error')
                return redirect(url_for('auth.change_email'))
            
            if not check_password_hash(current_user.password, password):
                flash('Неверный пароль', 'error')
                return redirect(url_for('auth.change_email'))
            
            existing_user = User.query.filter(
                func.lower(User.email) == func.lower(new_email),
                User.application_id == get_current_application_id()
            ).first()
            if existing_user and existing_user.id != current_user.id:
                flash('Пользователь с таким email уже существует', 'error')
                return redirect(url_for('auth.change_email'))
            
            if new_email.lower() == current_user.email.lower():
                flash('Новый email совпадает с текущим', 'error')
                return redirect(url_for('auth.change_email'))
            
            try:
                import secrets
                import string
                confirmation_code = ''.join(secrets.choice(string.digits) for _ in range(6))
                
                session['new_email'] = new_email
                session['email_confirmation_code'] = confirmation_code
                session['email_confirmation_expires'] = (datetime.utcnow() + timedelta(minutes=10)).isoformat()
                
                send_email(
                    recipient_email=new_email,
                    message=f'{confirmation_code}',
                    email_type="code"
                )
                
                flash('Код подтверждения отправлен на новый email', 'success')
                return redirect(url_for('auth.change_email'))
                
            except Exception as e:
                current_app.logger.error(f"Error sending confirmation email: {str(e)}")
                flash('Ошибка при отправке кода подтверждения', 'error')
                return redirect(url_for('auth.change_email'))


@auth.route('/resend-email-code', methods=['POST'])
@login_required
def resend_email_code():
    try:
        new_email = session.get('new_email')
        if not new_email:
            flash('Сессия истекла. Попробуйте снова', 'error')
            return redirect(url_for('auth.change_email'))
        
        import secrets
        import string
        confirmation_code = ''.join(secrets.choice(string.digits) for _ in range(6))
        session['email_confirmation_code'] = confirmation_code
        session['email_confirmation_expires'] = (datetime.utcnow() + timedelta(minutes=10)).isoformat()
        
        send_email(
            recipient_email=new_email,
            message=f'{confirmation_code}',
            email_type="code"
        )
        
        flash('Новый код подтверждения отправлен на почту', 'success')
        return redirect(url_for('auth.change_email'))
        
    except Exception as e:
        current_app.logger.error(f"Error resending confirmation code: {str(e)}")
        flash('Ошибка при отправке кода', 'error')
        return redirect(url_for('auth.change_email'))
    
@auth.route('/clear-email-session', methods=['POST'])
@login_required
def clear_email_session():
    try:
        session.pop('new_email', None)
        session.pop('email_confirmation_code', None)
        session.pop('email_confirmation_expires', None)
        return jsonify({'success': True})
    except Exception as e:
        current_app.logger.error(f"Error clearing email session: {str(e)}")
        return jsonify({'success': False, 'error': str(e)}), 500



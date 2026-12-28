"""Модели enPlans: планы, согласование, мероприятия, показатели,
статистика. Общие модели (пользователи, организации, справочники, чат,
уведомления) лежат в common_models и реэкспортируются отсюда, чтобы код
приложения брал всё из website.models."""
import secrets
import string

from sqlalchemy import CheckConstraint, Numeric, UniqueConstraint
from sqlalchemy.orm import backref

from common_models import (
    db, current_utc_time,
    User, Organization, Region, Ministry, Notification, DirUnit, News,
    ChatMessage, Chat, Role,
)


def generate_static_token(length=20):
    alphabet = string.ascii_letters + string.digits
    return ''.join(secrets.choice(alphabet) for _ in range(length))


class PlanApprovalPath(db.Model):
    __tablename__ = 'plan_approval_paths'
    __table_args__ = {'schema': 'enplans'}
    id = db.Column(db.Integer, primary_key=True)
    plan_id = db.Column(db.Integer, db.ForeignKey('enplans.plans.id'), nullable=False)
    step_order = db.Column(db.Integer, nullable=False)
    organization_id = db.Column(db.Integer, db.ForeignKey('core.organization.id'), nullable=False)
    step_type = db.Column(db.String(20), nullable=False)
    is_viewed = db.Column(db.Boolean, default=False)
    viewed_at = db.Column(db.DateTime, nullable=True)
    created_at = db.Column(db.DateTime, nullable=False)

    cycle = db.Column(db.Integer, nullable=False, default=1, server_default='1')

    viewed_by_user_id = db.Column(db.Integer, db.ForeignKey('core.user.id'), nullable=True)

    viewed_by_snapshot = db.Column(db.String(255), nullable=True)

    rejected_at = db.Column(db.DateTime, nullable=True)
    rejected_by_snapshot = db.Column(db.String(255), nullable=True)

    # Plan_tickets и plan_approval_paths ссылаются друг на друга: этот ключ
    # создаётся отдельным ALTER после обеих таблиц.
    ticket_id = db.Column(db.Integer, db.ForeignKey('enplans.Plan_tickets.id', use_alter=True,
                                                    name='fk_plan_approval_paths_ticket_id'), nullable=True)
    ticket = db.relationship('PlanTicket', foreign_keys=[ticket_id], post_update=True)

    sender_post = db.Column(db.String(255), nullable=True)
    sender_name = db.Column(db.String(255), nullable=True)
    sender_phone = db.Column(db.String(255), nullable=True)
    sender_email = db.Column(db.String(255), nullable=True)

    pending_signer_user_id = db.Column(db.Integer, db.ForeignKey('core.user.id'), nullable=True)
    is_signed = db.Column(db.Boolean, default=False, nullable=False, server_default='false')
    submitted_by_user_id = db.Column(db.Integer, db.ForeignKey('core.user.id'), nullable=True)
    pending_decision = db.Column(db.String(20), nullable=True)

    signed_by_user_id = db.Column(db.Integer, db.ForeignKey('core.user.id'), nullable=True)
    signed_at = db.Column(db.DateTime, nullable=True)
    signed_by_snapshot = db.Column(db.String(255), nullable=True)

    is_internal = db.Column(db.Boolean, nullable=False, default=False, server_default='false')
    forwarded_to_user_id = db.Column(db.Integer, db.ForeignKey('core.user.id'), nullable=True)

    log_action = db.Column(db.String(20), nullable=True)
    route_snapshot = db.Column(db.String(255), nullable=True)

    stage = db.Column(db.Integer, nullable=True)

    plan = db.relationship("Plan", back_populates="approval_paths")
    organization = db.relationship("Organization", foreign_keys=[organization_id],
                                   backref=backref("approval_paths", lazy=True))
    viewed_by = db.relationship("User", foreign_keys=[viewed_by_user_id])
    pending_signer = db.relationship("User", foreign_keys=[pending_signer_user_id])
    submitted_by = db.relationship("User", foreign_keys=[submitted_by_user_id])
    signed_by = db.relationship("User", foreign_keys=[signed_by_user_id])
    forwarded_to = db.relationship("User", foreign_keys=[forwarded_to_user_id])

    STEP_TYPES = {
        'region': 'Региональное управление',
        'coordinator': 'Согласовывающая организация',
        'approver': 'Утверждающая организация',
        'signer': 'Внутреннее подписание'
    }
    
    @property
    def step_type_label(self):
        return self.STEP_TYPES.get(self.step_type, self.step_type)
    
    def __repr__(self):
        return f'<PlanApprovalPath plan_id={self.plan_id} step_order={self.step_order} type={self.step_type}>'


class EcpCheck(db.Model):
    """Пройденная проверка сертификата ЭЦП (website/ecp.py): одноразовая
    отметка, без которой нельзя подписать, и след о том, каким
    сертификатом подписано. Сам файл сертификата не хранится."""
    __tablename__ = 'ecp_checks'
    __table_args__ = {'schema': 'enplans'}
    id = db.Column(db.Integer, primary_key=True)
    # Пусто, пока регистрация не завершена и аккаунта ещё нет.
    user_id = db.Column(db.Integer, db.ForeignKey('core.user.id', ondelete='SET NULL'), nullable=True, index=True)
    plan_id = db.Column(db.Integer, db.ForeignKey('enplans.plans.id', ondelete='SET NULL'), nullable=True, index=True)
    approval_path_id = db.Column(db.Integer, db.ForeignKey('enplans.plan_approval_paths.id', ondelete='SET NULL'), nullable=True)
    organization_id = db.Column(db.Integer, db.ForeignKey('core.organization.id', ondelete='SET NULL'), nullable=True)
    # ФИО, с которыми сверяли сертификат.
    person = db.Column(db.String(500), nullable=False)

    serial_number = db.Column(db.String(64), nullable=False)
    fingerprint = db.Column(db.String(64), nullable=False)
    owner_name = db.Column(db.String(500), nullable=False)
    owner_unp = db.Column(db.String(9), nullable=True)
    issuer = db.Column(db.String(1000), nullable=False)
    valid_from = db.Column(db.DateTime, nullable=False)
    valid_to = db.Column(db.DateTime, nullable=False)
    # False — в сертификате этого поля не нашлось (несовпадение не сохраняется).
    name_matched = db.Column(db.Boolean, nullable=False)
    unp_matched = db.Column(db.Boolean, nullable=False)

    created_at = db.Column(db.DateTime, nullable=False, default=current_utc_time)
    used_at = db.Column(db.DateTime, nullable=True)
    action = db.Column(db.String(20), nullable=True)  # registration / plan / decision


class PlanColumnConfig(db.Model):
    __tablename__ = 'plan_column_configs'
    __table_args__ = {'schema': 'enplans'}
    id = db.Column(db.Integer, primary_key=True)
    plan_id = db.Column(db.Integer, db.ForeignKey('enplans.plans.id'), nullable=False)
    year = db.Column(db.Integer, nullable=False)
    label = db.Column(db.String(50), nullable=False)
    
    plan = db.relationship("Plan", back_populates="column_configs")


class PlanExecutor(db.Model):
    __tablename__ = 'plan_executors'
    __table_args__ = {'schema': 'enplans'}
    id = db.Column(db.Integer, primary_key=True)
    plan_id = db.Column(db.Integer, db.ForeignKey('enplans.plans.id'), nullable=False)
    user_id = db.Column(db.Integer, db.ForeignKey('core.user.id'), nullable=False)
    added_at = db.Column(db.DateTime, nullable=False, default=current_utc_time)

    is_developer = db.Column(db.Boolean, default=False, server_default='false')
    developer_name = db.Column(db.String(255), nullable=True)
    developer_phone = db.Column(db.String(255), nullable=True)
    developer_email = db.Column(db.String(255), nullable=True)

    plan = db.relationship('Plan', back_populates='executors')
    user = db.relationship('User')


class ToeCost(db.Model):
    """Стоимость 1 т у.т. на год плана. При создании плана значение
    копируется в Plan.cost_per_toe_usd, поэтому правка здесь не меняет
    уже созданные планы."""
    __tablename__ = 'toe_costs'
    __table_args__ = (
        UniqueConstraint('year', name='uq_toe_costs_year'),
        CheckConstraint('cost_usd > 0', name='ck_toe_costs_cost_usd_positive'),
        {'schema': 'enplans'},
    )
    id = db.Column(db.Integer, primary_key=True)
    year = db.Column(db.Integer, nullable=False)
    cost_usd = db.Column(Numeric(precision=10, scale=2), nullable=False)


class Plan(db.Model):
    __tablename__ = 'plans'
    __table_args__ = {'schema': 'enplans'}
    id = db.Column(db.Integer, primary_key=True)
    token = db.Column(db.String(32), unique=True, nullable=False, default=lambda: generate_static_token(), index=True)
    year = db.Column(db.Integer, nullable=False)
    begin_time = db.Column(db.DateTime, nullable=False, default=current_utc_time)
    change_time = db.Column(db.DateTime, nullable=False, default=current_utc_time)
    sent_time = db.Column(db.DateTime)
    audit_time = db.Column(db.DateTime)
    
    energy_saving = db.Column(Numeric(scale=1))
    share_fuel = db.Column(Numeric(scale=2))
    saving_fuel = db.Column(Numeric(scale=1))
    share_energy = db.Column(Numeric(scale=2))
    
    afch = db.Column(db.Boolean, default=False)
    usd_rate = db.Column(Numeric(scale=4))
    # На какую дату взят курс Национального банка; пусто — курс введён вручную.
    usd_rate_date = db.Column(db.Date)
    cost_per_toe_usd = db.Column(Numeric(scale=2))
    
    is_draft = db.Column(db.Boolean, default=True)
    is_control = db.Column(db.Boolean, default=False)
    is_sent = db.Column(db.Boolean, default=False)
    
    is_error = db.Column(db.Boolean, default=False)
    is_approved = db.Column(db.Boolean, default=False)
    
    plan_type = db.Column(db.String(50), nullable=True)
    user_id = db.Column(db.Integer, db.ForeignKey('core.user.id'))

    pending_signer_user_id = db.Column(db.Integer, db.ForeignKey('core.user.id'), nullable=True)
    is_signed = db.Column(db.Boolean, default=False, nullable=False, server_default='false')
    submitted_by_user_id = db.Column(db.Integer, db.ForeignKey('core.user.id'), nullable=True)
    internal_signed_by_user_id = db.Column(db.Integer, db.ForeignKey('core.user.id'), nullable=True)
    internal_signed_at = db.Column(db.DateTime, nullable=True)
    internal_signed_by_snapshot = db.Column(db.String(255), nullable=True)
    pending_coordinator_ids = db.Column(db.String(500), nullable=True)
    pending_approver_id = db.Column(db.Integer, nullable=True)

    snapshot_of_plan_id = db.Column(db.Integer, db.ForeignKey('enplans.plans.id'), nullable=True)
    snapshot_at = db.Column(db.DateTime, nullable=True)
    snapshot_of = db.relationship('Plan', remote_side=[id], foreign_keys=[snapshot_of_plan_id])

    org_id = db.Column(db.Integer, db.ForeignKey('core.organization.id'))
    tickets = db.relationship('PlanTicket', back_populates='plan', lazy=True, cascade="all, delete-orphan")
    events = db.relationship('Event', back_populates='plan', lazy=True, cascade="all, delete-orphan")
    indicators_usage = db.relationship('IndicatorUsage', back_populates='plan', lazy=True, cascade="all, delete-orphan")
    column_configs = db.relationship('PlanColumnConfig', back_populates='plan', lazy=True, cascade="all, delete-orphan")
    executors = db.relationship('PlanExecutor', back_populates='plan', lazy=True, cascade="all, delete-orphan")
    files = db.relationship('PlanFile', back_populates='plan', lazy=True, cascade="all, delete-orphan",
                            order_by='PlanFile.id')
    approval_paths = db.relationship('PlanApprovalPath', back_populates='plan', lazy=True, cascade="all, delete-orphan")

    # Связи с общими моделями объявлены здесь: в common_models у User и
    # Organization нет ссылок на таблицы приложений (user.plans, organization.plans).
    user = db.relationship("User", foreign_keys=[user_id],
                           backref=backref("plans", lazy=True, cascade="all, delete-orphan"))
    organization = db.relationship("Organization", foreign_keys=[org_id], backref=backref("plans", lazy=True))

    pending_signer = db.relationship("User", foreign_keys=[pending_signer_user_id])
    submitted_by = db.relationship("User", foreign_keys=[submitted_by_user_id])
    internal_signed_by = db.relationship("User", foreign_keys=[internal_signed_by_user_id])

    @property
    def is_historical(self):
        return self.snapshot_of_plan_id is not None

    @property
    def reviewed_at(self):
        """Когда план последний раз проверили: согласовали, утвердили или
        вернули с замечаниями. Внутреннее рассмотрение не считается."""
        if self.is_historical:
            # Снимок создаётся в момент возврата с замечаниями.
            return self.snapshot_at
        dates = [d for p in self.approval_paths if not p.is_internal
                 for d in (p.viewed_at, p.rejected_at) if d]
        return max(dates, default=None)


class PlanFile(db.Model):
    """Файл плана (расчёты, приказы, обоснования), до MAX_PLAN_FILES на план.
    Сам файл — в PLAN_FILES_UPLOAD_FOLDER под именем filename (utils/teo.py)."""
    __tablename__ = 'plan_files'
    __table_args__ = {'schema': 'enplans'}
    id = db.Column(db.Integer, primary_key=True)
    plan_id = db.Column(db.Integer, db.ForeignKey('enplans.plans.id'), nullable=False, index=True)
    filename = db.Column(db.String(255), nullable=False)
    original_name = db.Column(db.String(400))
    uploaded_at = db.Column(db.DateTime)

    plan = db.relationship('Plan', back_populates='files')

    def as_dict(self):
        return {'id': self.id, 'name': self.original_name or 'Файл плана',
                'uploaded_at': self.uploaded_at.strftime('%d.%m.%Y') if self.uploaded_at else None}


class PlanTicket(db.Model):
    __tablename__ = 'Plan_tickets'
    __table_args__ = {'schema': 'enplans'}
    id = db.Column(db.Integer, primary_key=True)
    begin_time = db.Column(db.DateTime)
    is_system = db.Column(db.Boolean, default=False)
    note = db.Column(db.String(500), nullable=False)
    plan_id = db.Column(db.Integer, db.ForeignKey('enplans.plans.id'))
    user_id = db.Column(db.Integer, db.ForeignKey('core.user.id'))
    plan = db.relationship("Plan", back_populates="tickets")
    user = db.relationship("User", backref=backref("tickets", lazy=True))

    attachment_filename = db.Column(db.String(255))
    attachment_original_name = db.Column(db.String(400))
    attachment_uploaded_at = db.Column(db.DateTime)

    approval_path_id = db.Column(db.Integer, db.ForeignKey('enplans.plan_approval_paths.id'), nullable=True)
    approval_path = db.relationship("PlanApprovalPath", foreign_keys=[approval_path_id])

class Direction(db.Model):
    __tablename__ = 'directions'
    __table_args__ = {'schema': 'enplans'}
    id = db.Column(db.Integer, primary_key=True)
    code = db.Column(db.String(400))
    name = db.Column(db.String(400))
    id_unit = db.Column(db.Integer, db.ForeignKey('core.DirUnit.IdUnit'))
    
    DateStart = db.Column(db.DateTime, default=current_utc_time)
    DateEnd = db.Column(db.DateTime)
    
    is_econom = db.Column(db.Boolean)
    is_increase = db.Column(db.Boolean)
    
    unit = db.relationship('DirUnit', backref='directions', foreign_keys=[id_unit])

class Event(db.Model):
    __tablename__ = 'events'
    __table_args__ = {'schema': 'enplans'}
    id = db.Column(db.Integer, primary_key=True)
    id_direction = db.Column(db.Integer, db.ForeignKey('enplans.directions.id'), nullable=False)
    id_plan = db.Column(db.Integer, db.ForeignKey('enplans.plans.id'), nullable=False)
    name = db.Column(db.String(4000), nullable=False)
    display_code = db.Column(db.String(400))
    
    Volume = db.Column(db.Integer)
    EffTut = db.Column(Numeric(scale=2))
    EffRub = db.Column(db.Integer)
    ExpectedQuarter = db.Column(db.String())
    EffCurrYear = db.Column(Numeric(scale=2))
    Payback = db.Column(Numeric(scale=1))
    ObchVolumeFin = db.Column(db.Integer)
    VolumeFinCurrentYear = db.Column(db.Integer)
    BudgetState = db.Column(db.Integer)
    BudgetRep = db.Column(db.Integer)
    BudgetLoc = db.Column(db.Integer)
    BudgetOther = db.Column(db.Integer)
    MoneyOwn = db.Column(db.Integer)
    MoneyLoan = db.Column(db.Integer)
    MoneyOther = db.Column(db.Integer)
    
    is_local = db.Column(db.Boolean)
    is_corrected = db.Column(db.Boolean, default=False)
    is_econom = db.Column(db.Boolean)
    is_increase = db.Column(db.Boolean)

    order = db.Column(db.Integer, default=None)
    plan = db.relationship("Plan", back_populates="events")
    direction = db.relationship('Direction', backref='events', foreign_keys=[id_direction])
    teo_files = db.relationship('EventFile', back_populates='event', cascade='all, delete-orphan',
                                order_by='EventFile.id')

    def as_dict(self):
        is_double_effect = self.direction.is_econom and self.direction.is_increase if self.direction else False
        
        return {
            'id': self.id,
            'name': self.name,
            'Volume': self.Volume,
            'EffTut': float(self.EffTut) if self.EffTut else None,
            'EffRub': self.EffRub,
            'ExpectedQuarter': self.ExpectedQuarter,
            'EffCurrYear': float(self.EffCurrYear) if self.EffCurrYear else None,
            'Payback': float(self.Payback) if self.Payback else None,
            'ObchVolumeFin': self.ObchVolumeFin,
            'VolumeFinCurrentYear': self.VolumeFinCurrentYear,
            'BudgetState': self.BudgetState,
            'BudgetRep': self.BudgetRep,
            'BudgetLoc': self.BudgetLoc,
            'BudgetOther': self.BudgetOther,
            'MoneyOwn': self.MoneyOwn,
            'MoneyLoan': self.MoneyLoan,
            'MoneyOther': self.MoneyOther,
            'is_local': self.is_local,
            'is_corrected': self.is_corrected,
            'is_econom': self.is_econom,
            'is_increase': self.is_increase,
            'is_double_effect': is_double_effect,
            'id_direction': self.id_direction,
            'direction_code': self.direction.code if self.direction else None,
            'direction_name': self.direction.name if self.direction else None,
            'teo_files': [f.as_dict() for f in self.teo_files]
        }


class EventFile(db.Model):
    """Файл ТЭО мероприятия (графа 20), до MAX_TEO_FILES на мероприятие.
    Сам файл — в TEO_UPLOAD_FOLDER под именем filename (utils/teo.py)."""
    __tablename__ = 'event_files'
    __table_args__ = {'schema': 'enplans'}
    id = db.Column(db.Integer, primary_key=True)
    event_id = db.Column(db.Integer, db.ForeignKey('enplans.events.id'), nullable=False, index=True)
    filename = db.Column(db.String(255), nullable=False)
    original_name = db.Column(db.String(400))
    uploaded_at = db.Column(db.DateTime)

    event = db.relationship('Event', back_populates='teo_files')

    def as_dict(self):
        return {'id': self.id, 'name': self.original_name or 'ТЭО'}


class Indicator(db.Model):
    __tablename__ = 'indicators'
    __table_args__ = {'schema': 'enplans'}
    id = db.Column(db.Integer, primary_key=True)
    id_unit = db.Column(db.Integer, db.ForeignKey('core.DirUnit.IdUnit'), nullable=False)
    code = db.Column(db.String(400))
    name = db.Column(db.String(400))
    CoeffToTut = db.Column(Numeric(scale=5))
    
    is_local = db.Column(db.Boolean, default=False)
    is_renewable = db.Column(db.Boolean, default=False)

    IsMandatory = db.Column(db.Boolean)
    Group = db.Column(db.Float)
    RowN = db.Column(db.Integer)

    is_computed = db.Column(db.Boolean, default=False, nullable=False)
    higher_is_better = db.Column(db.Boolean, nullable=True)
    is_custom = db.Column(db.Boolean, default=False, nullable=False)

    DateStart = db.Column(db.DateTime, default=None)
    DateEnd = db.Column(db.DateTime, default=None)
    unit = db.relationship('DirUnit', backref='indicators')
    indicators_usage = db.relationship("IndicatorUsage", back_populates="indicator")

class IndicatorUsage(db.Model):
    __tablename__ = 'indicators_usage'
    __table_args__ = {'schema': 'enplans'}
    id = db.Column(db.Integer, primary_key=True)
    id_indicator = db.Column(db.Integer, db.ForeignKey('enplans.indicators.id'), nullable=False)
    note = db.Column(db.String(), default=None, nullable=True)
    id_plan = db.Column(db.Integer, db.ForeignKey('enplans.plans.id'), nullable=False)
    QYearBeforePrev = db.Column(Numeric(scale=2))
    QYearPrev = db.Column(Numeric(scale=2))
    QYearCurrent = db.Column(Numeric(scale=2))
    
    is_local = db.Column(db.Boolean, default=False)
    is_renewable = db.Column(db.Boolean, default=False)
    
    coeff_before_prev = db.Column(Numeric(scale=5), nullable=True)
    coeff_prev = db.Column(Numeric(scale=5), nullable=True)         
    coeff_current = db.Column(Numeric(scale=5), nullable=True)
    
    indicator = db.relationship("Indicator", back_populates="indicators_usage")
    plan = db.relationship("Plan", back_populates="indicators_usage")

    def get_coeff_for_year(self, year_type):
        base_coeff = self.indicator.CoeffToTut
        
        if year_type == 'before':
            return self.coeff_before_prev if self.coeff_before_prev is not None else base_coeff
        elif year_type == 'prev':
            return self.coeff_prev if self.coeff_prev is not None else base_coeff
        elif year_type == 'current':
            return self.coeff_current if self.coeff_current is not None else base_coeff
        return base_coeff

    def as_dict(self):
        return {
            'id': self.id,
            'id_indicator': self.id_indicator,
            'id_plan': self.id_plan,
            'QYearBeforePrev': self.QYearBeforePrev,
            'QYearPrev': self.QYearPrev,
            'QYearCurrent': self.QYearCurrent,
            'coeff_before_prev': self.coeff_before_prev,
            'coeff_prev': self.coeff_prev,
            'coeff_current': self.coeff_current,
            'CoeffToTut': self.get_coeff_for_year('current'),
            'name': self.indicator.name
        }

   
class StatPlan(db.Model):
    __tablename__ = "stat_plans"
    id = db.Column(db.Integer, primary_key=True)
    organization_id = db.Column(db.Integer, db.ForeignKey("core.organization.id"), nullable=False)
    type = db.Column(db.String(10), nullable=False)
    year = db.Column(db.Integer, nullable=False)
    # За сколько месяцев с начала года отчёт; пусто — за весь год (старые загрузки).
    months = db.Column(db.Integer, nullable=True)
    uploaded_by_id = db.Column(db.Integer, db.ForeignKey("core.user.id"), nullable=True)
    uploaded_at = db.Column(db.DateTime)
    organization = db.relationship("Organization", backref="stat_plans")
    uploaded_by = db.relationship("User")
 
    values = db.relationship(
        "StatPlanValue",
        back_populates="stat_plan",
        lazy=True,
        cascade="all, delete-orphan",
    )
 
    __table_args__ = (
        UniqueConstraint(
            "organization_id", "type", "year",
            name="uq_stat_plan_org_type_year",
        ),
        {'schema': 'enplans'},
    )
 
    def __repr__(self):
        return f"<StatPlan {self.type} {self.year} org={self.organization_id}>"
 
    def get_value(self, row_code, column_code):
        row_code, column_code = str(row_code), str(column_code)
        for v in self.values:
            if v.row_code == row_code and v.column_code == column_code:
                return v.value
        return None
 

class StatPlanValue(db.Model):
    __tablename__ = "stat_plan_values"
 
    id = db.Column(db.Integer, primary_key=True)
    stat_plan_id = db.Column(db.Integer, db.ForeignKey("enplans.stat_plans.id"), nullable=False)
 
    row_code = db.Column(db.String(20), nullable=False)
    row_name = db.Column(db.String(500))
    column_code = db.Column(db.String(10), nullable=False)
    value = db.Column(db.Numeric(scale=4))
 
    stat_plan = db.relationship("StatPlan", back_populates="values")
 
    __table_args__ = (
        UniqueConstraint(
            "stat_plan_id", "row_code", "column_code",
            name="uq_stat_value_cell",
        ),
        {'schema': 'enplans'},
    )
 
    def __repr__(self):
        return f"<StatPlanValue row={self.row_code} col={self.column_code} val={self.value}>"


__all__ = [
    'User', 'Organization', 'Region', 'Ministry',
    'Notification', 'PlanApprovalPath', 'PlanColumnConfig', 'PlanExecutor', 'Plan',
    'PlanFile', 'PlanTicket', 'DirUnit', 'Direction', 'News', 'Event', 'EventFile', 'Indicator',
    'IndicatorUsage', 'StatPlan', 'StatPlanValue', 'ChatMessage', 'Chat',
    'Role', 'generate_static_token',
]

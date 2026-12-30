import logging
import re
from decimal import Decimal
from flask import current_app
from .currency_rates import get_plan_toe_cost, get_usd_rate_with_fallback
from .plans import to_decimal_2, to_decimal_1, generate_unique_display_code
from .teo import PERIOD_CODES
from website.models import Direction, Event
from common_models import db

logger = logging.getLogger(__name__)

def parse_number_with_comma(value):
    if not value:
        return 0
    if isinstance(value, (int, float)):
        return int(value)
    try:
        cleaned = str(value).replace(',', '.')
        return int(float(cleaned))
    except (ValueError, TypeError):
        return 0

# Номера и названия — как в окне мероприятия (plan_events.html).
EVENT_MONEY_FIELDS = {
    'ObchVolumeFin': '[11] Общий объем финансирования, руб.',
    'BudgetState': '[13] республиканский бюджет на финансирование госпрограммы',
    'BudgetRep': '[14] республиканский бюджет',
    'BudgetLoc': '[15] местный бюджет',
    'BudgetOther': '[16] другие бюджетные средства',
    'MoneyOwn': '[17] собственные средства организации',
    'MoneyLoan': '[18] кредиты банков, займы',
    'MoneyOther': '[19] Иные',
}
EVENT_NAME_MAX = 4000
INTEGER_MAX = 2_147_483_647  # целочисленный столбец в базе


def _read_number(form_data, field, label, errors, whole=False):
    raw = (form_data.get(field) or '').strip().replace(',', '.')
    if not raw:
        return Decimal(0)
    if not re.fullmatch(r'\d+(\.\d*)?', raw):
        errors.append(f'«{label}»: введите неотрицательное число без пробелов')
        return None
    value = Decimal(raw)
    if whole and value != value.to_integral_value():
        errors.append(f'«{label}»: введите целое число')
        return None
    if value > INTEGER_MAX:
        errors.append(f'«{label}»: слишком большое число, не больше {INTEGER_MAX}')
        return None
    return value


def check_event_form(form_data):
    """Проверяет поля мероприятия до сохранения. Бросает ValueError, в тексте
    которого названы все неверно заполненные поля."""
    errors = []
    name = (form_data.get('name') or '').strip()
    if not name:
        errors.append('«[3] Наименование мероприятия»: заполните поле')
    elif len(name) > EVENT_NAME_MAX:
        errors.append(f'«[3] Наименование мероприятия»: не длиннее {EVENT_NAME_MAX} символов')

    volume = _read_number(form_data, 'Volume', '[5] Объем внедрения', errors, whole=True)
    if volume == 0:
        errors.append('«[5] Объем внедрения»: введите число больше 0')
    _read_number(form_data, 'EffTut', '[6] Годовой эффект, т у.т.', errors)
    if not (form_data.get('ExpectedQuarter') or '').strip():
        errors.append('«[8] Ожидаемый срок внедрения мероприятия, квартал»: выберите квартал')
    _read_number(form_data, 'EffCurrYear', '[9] Эффект в текущем году, т у.т.', errors)
    _read_number(form_data, 'Payback', '[10] Срок окупаемости, лет', errors)
    _read_number(form_data, 'EffRub', '[7] Годовой эффект, руб.', errors)

    money = {field: _read_number(form_data, field, label, errors) for field, label in EVENT_MONEY_FIELDS.items()}
    current_year = sum(value or 0 for field, value in money.items() if field != 'ObchVolumeFin')
    if current_year > INTEGER_MAX:
        errors.append(f'«[12] Объем финансирования в текущем году, руб.»: сумма граф 13–19 больше {INTEGER_MAX}')

    if errors:
        raise ValueError('Мероприятие не сохранено. ' + '; '.join(errors) + '.')


def check_eff_rub(value):
    if value > INTEGER_MAX:
        raise ValueError('Мероприятие не сохранено. «[7] Годовой эффект, руб.» получился слишком большим: '
                         'проверьте графу [6], т у.т.')


# Источники финансирования: их сумма — графа 12.
EVENT_SOURCE_FIELDS = tuple(field for field in EVENT_MONEY_FIELDS if field != 'ObchVolumeFin')
# Что можно менять прямо в таблице.
EVENT_CELL_FIELDS = ('id_direction', 'name', 'Volume', 'EffTut', 'EffRub', 'ExpectedQuarter', 'EffCurrYear',
                     'Payback', *EVENT_MONEY_FIELDS)


def new_direction(event, id_direction):
    """Направление, на которое меняют код мероприятия (графа 2), или None,
    если код прежний. Бросает ValueError, если этой части плана код не подходит."""
    raw = str(id_direction or '').strip()
    if raw in ('', str(event.id_direction)):
        return None
    direction = db.session.get(Direction, int(raw)) if raw.isdigit() else None
    if (not direction or direction.DateEnd or direction.code in PERIOD_CODES
            or not (direction.is_increase if event.is_increase else direction.is_econom)):
        raise ValueError('Мероприятие не сохранено. «[2] Код основных направлений энергосбережения»: выберите код из списка.')
    return direction


def event_locked_fields(event):
    """Поля мероприятия, которые нельзя менять вручную: {поле: почему}.
    Правила те же, что в окне редактирования (editEventModal)."""
    locked = {'VolumeFinCurrentYear': 'Считается автоматически: сумма граф 13–19'}
    if event.is_increase:
        return locked

    direction = event.direction
    if direction and direction.is_econom and direction.is_increase:
        locked['EffRub'] = 'Считается автоматически по курсу доллара'
        locked['Payback'] = 'Срок окупаемости этого мероприятия указывается в части 3'
        for field in EVENT_MONEY_FIELDS:
            locked[field] = 'Финансирование этого мероприятия указывается в части 3'
    elif not direction or direction.code != '1013':
        locked['EffRub'] = 'Считается автоматически по курсу доллара'
        locked['Payback'] = 'Считается автоматически: графа 11 делится на графу 7'
    return locked


def event_cell_form(event, field, value):
    """Поля формы для правки одной ячейки: остальные берутся из мероприятия,
    дальше действуют общие проверки и расчёт. Возвращает (форма, пояснение).
    Бросает ValueError, если поле закрыто или значение не подходит."""
    if field not in EVENT_CELL_FIELDS:
        raise ValueError('Это поле нельзя изменить в таблице')
    reason = event_locked_fields(event).get(field)
    if reason:
        raise ValueError(f'Это поле не редактируется. {reason}.')

    form = {name: '' if getattr(event, name) is None else str(getattr(event, name)) for name in EVENT_CELL_FIELDS}
    form['event_category'] = 'corrected' if event.is_corrected else 'local'
    form[field] = (value or '').strip()
    check_event_form(form)

    if field == 'ExpectedQuarter' and not re.fullmatch(r'[1-4]|1-[234]|2-[34]|3-4', form[field]):
        raise ValueError('Выберите квартал из списка')
    if field in ('EffTut', 'EffCurrYear') and to_decimal_2(form['EffCurrYear']) > to_decimal_2(form['EffTut']):
        raise ValueError('Эффект в текущем году (графа 9) не может быть больше годового (графа 6)')

    notice = None
    direction = new_direction(event, form['id_direction'])
    if direction and not event.is_increase:
        if direction.is_increase and (event.ObchVolumeFin or event.VolumeFinCurrentYear):
            raise ValueError(f'По коду {direction.code} финансирование указывается в части 3, графы 11–19 здесь обнулятся. '
                             'Чтобы продолжить, смените код в окне «Редактировать».')
        if direction.code == '1013':
            notice = 'По коду 1013 графы 7 и 10 заполняются вручную: проверьте их.'

    if field == 'ObchVolumeFin' or field in EVENT_SOURCE_FIELDS:
        current_year = sum(parse_number_with_comma(form[name]) for name in EVENT_SOURCE_FIELDS)
        if parse_number_with_comma(form['ObchVolumeFin']) < current_year:
            if field == 'ObchVolumeFin':
                raise ValueError('Общий объем финансирования (графа 11) не может быть меньше объема '
                                 f'в текущем году (графа 12): {current_year} руб.')
            # Как в окне: общий объём подтягивается к сумме источников.
            form['ObchVolumeFin'] = str(current_year)
            notice = f'Общий объем финансирования (графа 11) увеличен до {current_year} руб.: он не может быть меньше графы 12.'
    return form, notice


def increase_eff_rub(event, eff_tut, eff_rub, rub_per_toe):
    """Графа 7 в Части 3: её вводят вручную. Но если прежняя сумма была
    расчётной, а изменили только т у.т., она пересчитывается."""
    if eff_rub != (event.EffRub or 0) or eff_tut == event.EffTut:
        return eff_rub
    # ±1 — форма округляет, а сервер отбрасывает копейки.
    if abs(eff_rub - float(event.EffTut or 0) * rub_per_toe) > 1:
        return eff_rub
    return int(float(eff_tut) * rub_per_toe)


def parse_usd_rate(raw):
    """Курс доллара из формы. Бросает ValueError с понятным текстом."""
    raw = (raw or '').strip().replace(',', '.')
    if not re.fullmatch(r'\d{1,3}(\.\d{1,4})?', raw) or Decimal(raw) <= 0:
        raise ValueError('Введите курс доллара: число больше нуля, не больше четырёх знаков после запятой')
    return Decimal(raw)


def recalculate_plan_rub(plan, usd_rate):
    """Ставит плану новый курс и пересчитывает по нему мероприятия: эффект в
    рублях (графа 7) и, в Части 2, срок окупаемости (графа 10).

    Введённое вручную не трогает: код 1013 в Части 2, а в Части 3 — суммы,
    которые не совпадают с расчётом по прежнему курсу, и срок окупаемости
    (кроме «двойного эффекта» — его система считает сама).
    Возвращает (пересчитано, оставлено как есть). Не коммитит."""
    cost = float(get_plan_toe_cost(plan))
    old_rate = float(plan.usd_rate) if plan.usd_rate else None
    new_rate = float(usd_rate)
    recalculated = kept = 0
    double_directions = set()

    for event in plan.events:
        code = event.direction.code if event.direction else None
        if code in PERIOD_CODES or event.EffTut is None:
            continue
        eff_tut = float(event.EffTut)

        if event.is_increase:
            # ±1 — форма округляет, а сервер отбрасывает копейки.
            is_manual = old_rate is None or abs((event.EffRub or 0) - eff_tut * cost * old_rate) > 1
        else:
            is_manual = code == '1013'
        if is_manual:
            kept += 1
            continue

        eff_rub = int(eff_tut * cost * new_rate)
        if eff_rub > INTEGER_MAX:
            raise ValueError(f'Курс не изменён: по мероприятию «{event.name}» эффект в рублях получается слишком большим')
        event.EffRub = eff_rub
        recalculated += 1

        # У «двойного эффекта» финансирование и окупаемость — в Части 3.
        is_double = event.direction and event.direction.is_econom and event.direction.is_increase
        if is_double:
            double_directions.add(event.id_direction)
        if not event.is_increase and not is_double:
            payback = float(event.ObchVolumeFin or 0) / eff_rub if eff_rub > 0 else 0
            event.Payback = to_decimal_1(0.1 if 0 < payback < 0.1 else payback)

    plan.usd_rate = usd_rate
    plan.cost_per_toe_usd = to_decimal_2(cost)
    db.session.flush()
    for direction_id in double_directions:
        update_double_effect_payback(plan.id, direction_id, commit=False)
    return recalculated, kept


def process_event_data(current_plan, direction, event_type, form_data):
    check_event_form(form_data)

    usd_rate, error = get_usd_rate_with_fallback(current_plan)
    
    if error:
        current_app.logger.error(f'Error getting USD rate for plan_id={current_plan.id}: {error}')
        raise ValueError(f'Невозможно получить курс доллара: {error}')
    
    # Свежий курс приходит как Decimal — с float он не перемножается.
    USD_RATE = float(usd_rate)
    
    COST_PER_TOE_USD = float(get_plan_toe_cost(current_plan))
    
    current_app.logger.info(f'Processing event data: plan_id={current_plan.id}, USD_RATE={USD_RATE}, COST_PER_TOE_USD={COST_PER_TOE_USD}')
    
    Volume = parse_number_with_comma(form_data.get('Volume'))
    EffTut_raw = form_data.get('EffTut')
    EffTut = float(to_decimal_2(EffTut_raw))
    ExpectedQuarter = form_data.get('ExpectedQuarter') or None
    EffCurrYear = to_decimal_2(form_data.get('EffCurrYear'))
    name = form_data.get('name') or None

    # При объёме внедрения = 1 мероприятие физически не может внедряться
    # "в течение" нескольких кварталов — только в одном конкретном.
    if Volume == 1 and ExpectedQuarter and '-' in ExpectedQuarter:
        raise ValueError('При объёме внедрения, равном 1, ожидаемый срок внедрения мероприятия должен быть одним конкретным кварталом (1, 2, 3 или 4), а не диапазоном.')
    
    event_category = form_data.get('event_category')
    current_app.logger.info(f'event_category from form: {event_category}')
    
    if event_category == 'local':
        is_local = True
        is_corrected = False
    elif event_category == 'corrected':
        is_local = False
        is_corrected = True
    else:
        is_local = True
        is_corrected = False
    
    current_app.logger.info(f'is_local={is_local}, is_corrected={is_corrected}')
    
    is_double_effect = direction.is_econom and direction.is_increase
    
    # Код 1013 ("Замена неэкономичных котлов и печей с низким коэффициентом
    # полезного действия на более эффективные") в Части 2 — графы 7
    # (EffRub) и 10 (Payback) заполняются напрямую юрлицом, не по формуле.
    is_manual_eff_rub = event_type == 'saving' and direction.code == '1013'

    if event_type == 'saving':
        EffRub = parse_number_with_comma(form_data.get('EffRub')) if is_manual_eff_rub else int(EffTut * COST_PER_TOE_USD * USD_RATE)
        check_eff_rub(EffRub)

        if is_double_effect:
            return {
                'name': name,
                'Volume': Volume,
                'EffTut': to_decimal_2(EffTut),
                'EffRub': EffRub,
                'ExpectedQuarter': ExpectedQuarter,
                'EffCurrYear': EffCurrYear,
                'Payback': None,
                'ObchVolumeFin': 0,
                'VolumeFinCurrentYear': 0,
                'BudgetState': 0,
                'BudgetRep': 0,
                'BudgetLoc': 0,
                'BudgetOther': 0,
                'MoneyOwn': 0,
                'MoneyLoan': 0,
                'MoneyOther': 0,
                'is_econom': True,
                'is_increase': False,
                'is_double_effect': True,
                'is_local': is_local,
                'is_corrected': is_corrected
            }
        
        ObchVolumeFin = parse_number_with_comma(form_data.get('ObchVolumeFin'))
        BudgetState = parse_number_with_comma(form_data.get('BudgetState'))
        BudgetRep = parse_number_with_comma(form_data.get('BudgetRep'))
        BudgetLoc = parse_number_with_comma(form_data.get('BudgetLoc'))
        BudgetOther = parse_number_with_comma(form_data.get('BudgetOther'))
        MoneyOwn = parse_number_with_comma(form_data.get('MoneyOwn'))
        MoneyLoan = parse_number_with_comma(form_data.get('MoneyLoan'))
        MoneyOther = parse_number_with_comma(form_data.get('MoneyOther'))
        
        VolumeFinCurrentYear = BudgetState + BudgetRep + BudgetLoc + BudgetOther + MoneyOwn + MoneyLoan + MoneyOther

        if is_manual_eff_rub:
            Payback = to_decimal_1(form_data.get('Payback'))
        else:
            Payback = None
            if EffRub > 0:
                payback_value = ObchVolumeFin / EffRub
                if payback_value < 0.1 and payback_value > 0:
                    payback_value = 0.1
                Payback = to_decimal_1(payback_value)

        return {
            'name': name,
            'Volume': Volume,
            'EffTut': to_decimal_2(EffTut),
            'EffRub': EffRub,
            'ExpectedQuarter': ExpectedQuarter,
            'EffCurrYear': EffCurrYear,
            'Payback': Payback,
            'ObchVolumeFin': ObchVolumeFin,
            'VolumeFinCurrentYear': VolumeFinCurrentYear,
            'BudgetState': BudgetState,
            'BudgetRep': BudgetRep,
            'BudgetLoc': BudgetLoc,
            'BudgetOther': BudgetOther,
            'MoneyOwn': MoneyOwn,
            'MoneyLoan': MoneyLoan,
            'MoneyOther': MoneyOther,
            'is_econom': True,
            'is_increase': False,
            'is_double_effect': False,
            'is_local': is_local,
            'is_corrected': is_corrected
        }

    if event_type == 'increase':
        BudgetState = parse_number_with_comma(form_data.get('BudgetState'))
        BudgetRep = parse_number_with_comma(form_data.get('BudgetRep'))
        BudgetLoc = parse_number_with_comma(form_data.get('BudgetLoc'))
        BudgetOther = parse_number_with_comma(form_data.get('BudgetOther'))
        MoneyOwn = parse_number_with_comma(form_data.get('MoneyOwn'))
        MoneyLoan = parse_number_with_comma(form_data.get('MoneyLoan'))
        MoneyOther = parse_number_with_comma(form_data.get('MoneyOther'))
        
        ObchVolumeFin = parse_number_with_comma(form_data.get('ObchVolumeFin'))
        VolumeFinCurrentYear = BudgetState + BudgetRep + BudgetLoc + BudgetOther + MoneyOwn + MoneyLoan + MoneyOther
        EffRub = parse_number_with_comma(form_data.get('EffRub'))

        # Графа 10 (срок окупаемости) в Части 3 заполняется юрлицом напрямую,
        # не по формуле ObchVolumeFin/EffRub. parse_number_with_comma() тут
        # не подходит — она округляет до целого (int(float(...))), а
        # Payback должен сохранять один знак после запятой.
        Payback = to_decimal_1(form_data.get('Payback'))

        return {
            'name': name,
            'Volume': Volume,
            'EffTut': to_decimal_2(EffTut),
            'EffRub': EffRub,
            'ExpectedQuarter': ExpectedQuarter,
            'EffCurrYear': EffCurrYear,
            'Payback': Payback,
            'ObchVolumeFin': ObchVolumeFin,
            'VolumeFinCurrentYear': VolumeFinCurrentYear,
            'BudgetState': BudgetState,
            'BudgetRep': BudgetRep,
            'BudgetLoc': BudgetLoc,
            'BudgetOther': BudgetOther,
            'MoneyOwn': MoneyOwn,
            'MoneyLoan': MoneyLoan,
            'MoneyOther': MoneyOther,
            'is_econom': False,
            'is_increase': True,
            'is_double_effect': False,
            'is_local': is_local,
            'is_corrected': is_corrected
        }

def create_event_record(current_plan, direction, event_data):
    current_app.logger.info(f'Creating event record: plan_id={current_plan.id}, direction_id={direction.id}')
    current_app.logger.info(f'event_data: is_local={event_data.get("is_local")}, is_corrected={event_data.get("is_corrected")}')
    
    display_code = generate_unique_display_code(direction.code, current_plan.id, direction.id)
    
    event = Event(
        id_direction=direction.id,
        id_plan=current_plan.id,
        display_code=display_code,
        name=event_data['name'],
        Volume=event_data['Volume'],
        EffTut=event_data['EffTut'],
        EffRub=event_data['EffRub'],
        ExpectedQuarter=event_data['ExpectedQuarter'],
        EffCurrYear=event_data['EffCurrYear'],
        Payback=event_data['Payback'],
        ObchVolumeFin=event_data['ObchVolumeFin'],
        VolumeFinCurrentYear=event_data['VolumeFinCurrentYear'],
        BudgetState=event_data['BudgetState'],
        BudgetRep=event_data['BudgetRep'],
        BudgetLoc=event_data['BudgetLoc'],
        BudgetOther=event_data['BudgetOther'],
        MoneyOwn=event_data['MoneyOwn'],
        MoneyLoan=event_data['MoneyLoan'],
        MoneyOther=event_data['MoneyOther'],
        is_local=event_data['is_local'],
        is_corrected=event_data['is_corrected'],
        is_econom=event_data['is_econom'],
        is_increase=event_data['is_increase']
    )
    
    current_app.logger.info(f'Event object created: is_local={event.is_local}, is_corrected={event.is_corrected}')
    return event

def update_double_effect_payback(plan_id, direction_id, commit=True):
    from sqlalchemy import and_
    
    current_app.logger.info(f'Updating double effect payback: plan_id={plan_id}, direction_id={direction_id}')
    
    saving_event = Event.query.filter(
        and_(
            Event.id_plan == plan_id,
            Event.id_direction == direction_id,
            Event.is_econom == True,
            Event.is_increase == False
        )
    ).first()
    
    increase_event = Event.query.filter(
        and_(
            Event.id_plan == plan_id,
            Event.id_direction == direction_id,
            Event.is_econom == False,
            Event.is_increase == True
        )
    ).first()
    
    if not saving_event:
        current_app.logger.warning(f'Saving event not found for plan_id={plan_id}, direction_id={direction_id}')
        return
    
    if not increase_event:
        current_app.logger.warning(f'Increase event not found for plan_id={plan_id}, direction_id={direction_id}')
        return
    
    current_app.logger.info(f'Found saving_event: EffRub={saving_event.EffRub}')
    current_app.logger.info(f'Found increase_event: EffRub={increase_event.EffRub}, VolumeFinCurrentYear={increase_event.VolumeFinCurrentYear}')
    
    total_eff_rub = (saving_event.EffRub or 0) + (increase_event.EffRub or 0)
    volume_fin = increase_event.VolumeFinCurrentYear or 0
    
    current_app.logger.info(f'Total EffRub: {total_eff_rub}, VolumeFinCurrentYear: {volume_fin}')
    
    MIN_PAYBACK = 0.1
    
    if total_eff_rub > 0:
        payback_value = volume_fin / total_eff_rub
        
        if payback_value < MIN_PAYBACK and payback_value > 0:
            current_app.logger.info(f'Payback value {payback_value} is less than minimum {MIN_PAYBACK}, setting to minimum')
            payback_value = MIN_PAYBACK
        
        payback = to_decimal_1(payback_value)
        increase_event.Payback = payback
        if commit:
            db.session.commit()
        current_app.logger.info(f'Double effect payback calculated and saved: {payback}')
    else:
        current_app.logger.warning(f'Total EffRub is zero, cannot calculate payback')
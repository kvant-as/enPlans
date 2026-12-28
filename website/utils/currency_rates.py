from datetime import date
from decimal import Decimal

import requests
from flask import current_app

from common_models import current_utc_time

NBRB_URLS = ('https://api.nbrb.by/exrates/rates/USD', 'https://www.nbrb.by/api/exrates/rates/USD')
# До деноминации 1 июля 2016 года курс считался в старых рублях.
NBRB_FIRST_DATE = date(2016, 7, 1)
# Курс на прошедшую дату не меняется, поэтому второй раз его не запрашиваем.
_nbrb_rates = {}


def parse_rate_date(raw):
    """Дата курса из формы (ГГГГ-ММ-ДД). Бросает ValueError с понятным текстом."""
    today = current_utc_time().date()
    try:
        day = date.fromisoformat((raw or '').strip())
    except ValueError:
        day = None
    if day is None or not NBRB_FIRST_DATE <= day <= today:
        raise ValueError(f'Выберите дату с {NBRB_FIRST_DATE:%d.%m.%Y} по {today:%d.%m.%Y}')
    return day


def fetch_nbrb_rate(day):
    """Официальный курс доллара Национального банка на дату. Бросает
    ValueError с понятным текстом, если банк не ответил."""
    if day in _nbrb_rates:
        return _nbrb_rates[day]
    for url in NBRB_URLS:
        try:
            # parammode=2 — валюта по буквенному коду: внутренний номер
            # доллара у банка менялся.
            response = requests.get(url, params={'parammode': 2, 'ondate': day.isoformat()}, timeout=6)
            response.raise_for_status()
            data = response.json()
            rate = (Decimal(str(data['Cur_OfficialRate'])) / int(data['Cur_Scale'])).quantize(Decimal('0.0001'))
            if rate > 0:
                _nbrb_rates[day] = rate
                return rate
        except Exception as e:
            current_app.logger.warning(f'NBRB rate for {day} is not available from {url}: {e}')
    raise ValueError(f'Не удалось получить курс Национального банка на {day:%d.%m.%Y}. '
                     'Повторите попытку позже.')


def fetch_usd_rate_from_belarusbank():
    try:
        url = 'https://belarusbank.by/api/kursExchange'
        response = requests.get(url, timeout=10)
        response.raise_for_status()
        
        data = response.json()
        
        if not data:
            return None, 'Empty response from BelarusBank API'

        for branch in data:
            usd_out_str = branch.get('USD_out')
            if usd_out_str:
                try:
                    usd_rate = Decimal(usd_out_str.replace(',', '.'))
                    usd_rate = usd_rate.quantize(Decimal('0.0001'))
                    return usd_rate, None
                except (ValueError, TypeError):
                    continue

        return None, 'USD rate not found in any branch response'

    except Exception as e:
        return None, f'BelarusBank error: {str(e)}'

def fetch_usd_rate_from_cbr():
    try:
        url = 'https://www.cbr-xml-daily.ru/daily_json.js'
        response = requests.get(url, timeout=10)
        response.raise_for_status()
        
        data = response.json()
        # Курсы ЦБ РФ — в российских рублях, поэтому белорусский курс
        # доллара считаем через BYN.
        usd, byn = data['Valute']['USD'], data['Valute']['BYN']
        usd_rate = (Decimal(str(usd['Value'])) / usd['Nominal']) / (Decimal(str(byn['Value'])) / byn['Nominal'])
        usd_rate = usd_rate.quantize(Decimal('0.0001'))
        
        return usd_rate, None
    except Exception as e:
        return None, f'CBR error: {str(e)}'

def fetch_today_usd_rate():
    """Курс на сегодня и его дата. Если Национальный банк не ответил —
    курс другого банка без даты: официальным на дату он не считается.
    (None, None), если не ответил никто."""
    today = current_utc_time().date()
    try:
        return fetch_nbrb_rate(today), today
    except ValueError:
        pass
    for source_func in (fetch_usd_rate_from_belarusbank, fetch_usd_rate_from_cbr):
        usd_rate, error = source_func()
        if usd_rate is not None:
            return usd_rate, None
        current_app.logger.warning(f'USD rate source failed: {error}')
    return None, None

def get_toe_cost(year):
    """Стоимость 1 т у.т. (долл. США) на год из таблицы toe_costs или None."""
    from website.models import ToeCost
    row = ToeCost.query.filter_by(year=year).first()
    return row.cost_usd if row else None

def get_plan_toe_cost(plan):
    """Стоимость 1 т у.т. для расчётов: записанная в плане, а если её там
    нет — по году плана. Бросает ValueError, если год не заполнен."""
    if plan.cost_per_toe_usd and plan.cost_per_toe_usd > 0:
        return plan.cost_per_toe_usd
    cost = get_toe_cost(plan.year)
    if cost is None:
        raise ValueError(f'На {plan.year} год не задана стоимость 1 т у.т.')
    return cost

def get_usd_rate_with_fallback(plan):
    if plan.usd_rate and float(plan.usd_rate) > 0:
        return float(plan.usd_rate), None
    
    usd_rate, _ = fetch_today_usd_rate()
    
    if usd_rate is None:
        return None, 'банки не отвечают, повторите позже'
    
    return usd_rate, None

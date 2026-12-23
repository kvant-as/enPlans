import requests
from decimal import Decimal
from flask import current_app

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

def fetch_usd_rate_from_nbrb():
    try:
        url = 'https://api.nbrb.by/exrates/rates/431'
        response = requests.get(url, timeout=10)
        response.raise_for_status()
        
        data = response.json()
        usd_rate = Decimal(str(data.get('Cur_OfficialRate')))
        usd_rate = usd_rate.quantize(Decimal('0.0001'))
        
        return usd_rate, None
    except Exception as e:
        return None, f'NBRB error: {str(e)}'

def fetch_usd_rate_from_national_bank():
    try:
        url = 'https://www.nbrb.by/api/exrates/rates/431'
        response = requests.get(url, timeout=10)
        response.raise_for_status()
        
        data = response.json()
        usd_rate = Decimal(str(data.get('Cur_OfficialRate')))
        usd_rate = usd_rate.quantize(Decimal('0.0001'))
        
        return usd_rate, None
    except Exception as e:
        return None, f'NationalBank error: {str(e)}'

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

def fetch_usd_rate_with_source():
    """Текущий курс и чей он (в родительном падеже: «по курсу …») или
    (None, None), если не ответил ни один источник."""
    sources = [
        ('Беларусбанка', fetch_usd_rate_from_belarusbank),
        ('Нацбанка', fetch_usd_rate_from_nbrb),
        ('Нацбанка', fetch_usd_rate_from_national_bank),
        ('ЦБ РФ', fetch_usd_rate_from_cbr),
    ]
    
    for source_name, source_func in sources:
        usd_rate, error = source_func()
        
        if usd_rate is not None:
            current_app.logger.info(f'Successfully fetched USD rate from {source_name}: {usd_rate}')
            return usd_rate, source_name
        else:
            current_app.logger.warning(f'Failed to fetch from {source_name}: {error}')
            continue
    
    return None, None

def fetch_usd_rate_from_any_source():
    usd_rate, _ = fetch_usd_rate_with_source()
    if usd_rate is None:
        return None, 'All USD rate sources failed'
    return usd_rate, None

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
    
    usd_rate, error = fetch_usd_rate_from_any_source()
    
    if usd_rate is None:
        return None, error
    
    return usd_rate, None
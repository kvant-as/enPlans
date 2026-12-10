import os
from flask import Blueprint, jsonify, request
import pandas as pd
from werkzeug.security import generate_password_hash

from common_models import current_utc_time, get_current_application_id
from website import csrf
from common_models.logs import get_logger

db_bp = Blueprint('db_bp', __name__, url_prefix='/database/')

logger = get_logger()

def fill_organizations(db):
    from ..models import Organization, Region
    
    def load_organizations_from_excel():
        base_path = os.path.join('website', 'static', 'files', 'spravochniki')
        
        files = {
            'regular': os.path.join(base_path, 'regulars.xlsx'),
            'coordinator': os.path.join(base_path, 'coordinators.xlsx'),
            'approver': os.path.join(base_path, 'approvers.xlsx')
        }
        
        existing_orgs = {}
        skipped_duplicates = 0
        created_count = 0
        updated_count = 0
        
        for org_type, file_path in files.items():
            try:
                if not os.path.exists(file_path):
                    logger.warning(f'No file: {file_path}')
                    continue
                
                df = pd.read_excel(file_path, header=3)
                df.columns = ['num', 'ynp', 'okpo', 'name']
                df = df.dropna(subset=['ynp', 'name'])
                df['ynp'] = df['ynp'].astype(str).str.strip()
                
                if 'okpo' in df.columns:
                    df['okpo'] = df['okpo'].apply(lambda x: str(int(x)) if pd.notna(x) and x != '' else '')
                
                for _, row in df.iterrows():
                    ynp = str(row['ynp']).strip()
                    name = str(row['name']).strip()
                    okpo = str(row['okpo']).strip() if pd.notna(row['okpo']) and str(row['okpo']).strip() != '' else ''
                    
                    if not okpo or okpo == '' or okpo == 'nan':
                        skipped_duplicates += 1
                        continue
                    
                    existing_org_by_okpo = Organization.query.filter_by(okpo=okpo).first()
                    
                    if existing_org_by_okpo:
                        org = existing_org_by_okpo
                        updated_count += 1
                        
                        if org_type == 'regular':
                            org.is_regular = True
                        elif org_type == 'coordinator':
                            org.is_coordinator = True
                        elif org_type == 'approver':
                            org.is_approver = True
                        
                        existing_orgs[ynp] = org
                        continue
                    
                    if ynp in existing_orgs:
                        org = existing_orgs[ynp]
                        if org_type == 'regular':
                            org.is_regular = True
                        elif org_type == 'coordinator':
                            org.is_coordinator = True
                        elif org_type == 'approver':
                            org.is_approver = True
                        continue
                    
                    org = Organization(
                        full_name=name,
                        ynp=ynp if ynp and ynp != 'nan' else None,
                        okpo=okpo if okpo and okpo != 'nan' else None,
                        is_active=True,
                        region_id=None,
                        is_regular=False,
                        is_coordinator=False,
                        is_approver=False,
                        is_region_management=False
                    )
                    
                    if org_type == 'regular':
                        org.is_regular = True
                    elif org_type == 'coordinator':
                        org.is_coordinator = True
                    elif org_type == 'approver':
                        org.is_approver = True
                    
                    db.session.add(org)
                    existing_orgs[ynp] = org
                    created_count += 1
                    
            except Exception as e:
                logger.error(f'Error with file {file_path}: {str(e)}')
                continue
        
        db.session.commit()
        logger.info(
            f'Организации: создано {created_count}, обновлено {updated_count}, '
            f'пропущено дубликатов {skipped_duplicates}'
        )
    
    def assign_regions_to_organizations():
        organizations = Organization.query.filter_by(region_id=None).all()
        
        assigned_count = 0
        deleted_count = 0
        skipped_count = 0
        
        for org in organizations:
            if not org.okpo or org.okpo == '' or org.okpo == 'nan':
                # Организации без ОКПО теперь допустимы (см. кнопку
                # «Добавить остальные организации» / fill_remaining_organizations)
                # — у них никогда не будет региона, и удалять их за это не
                # нужно, в отличие от организаций с нечитаемым/неполным ОКПО ниже.
                skipped_count += 1
                continue

            okpo_str = str(org.okpo).strip()
            
            if len(okpo_str) < 4:
                db.session.delete(org)
                deleted_count += 1
                continue
            
            try:
                region_number = int(okpo_str[-4])
            except ValueError:
                db.session.delete(org)
                deleted_count += 1
                continue
            
            region = Region.query.filter_by(number=region_number).first()
            if region:
                org.region_id = region.id
                assigned_count += 1
            else:
                db.session.delete(org)
                deleted_count += 1
        
        db.session.commit()
        logger.info(
            f'Регионы: назначено {assigned_count} организациям, '
            f'удалено {deleted_count} организаций без региона, '
            f'пропущено (без ОКПО) {skipped_count}'
        )
    
    def assign_region_management_to_organizations():
        search_pattern = '%управление по надзору за рациональным использованием ТЭР%'
        
        organizations = Organization.query.filter(
            Organization.full_name.ilike(search_pattern),
            Organization.is_region_management == False
        ).all()
        
        assigned_count = 0
        
        for org in organizations:
            org.is_region_management = True
            assigned_count += 1
        
        db.session.commit()
        logger.info(
            f'Региональное управление: назначено {assigned_count} организациям'
        )
    
    logger.info('Начинаем загрузку организаций...')
    load_organizations_from_excel()
    assign_regions_to_organizations()
    assign_region_management_to_organizations()
    logger.info('Загрузка организаций завершена')


def fill_remaining_organizations(db):
    """Кнопка «Добавить остальные организации» — добирает из тех же трёх
    справочников (regulars/coordinators/approvers.xlsx), что и
    fill_organizations(), строки БЕЗ ОКПО, которые та функция пропускает
    (там ОКПО обязателен — без него не определить регион). Такие
    организации создаются с okpo=None и region_id=None — привязать их к
    региону невозможно и не предполагается, поэтому assign_regions_to_organizations
    здесь намеренно не вызывается.

    УНП не уникален на уровне БД, поэтому дедуп — вручную (как и в
    load_organizations_from_excel выше): по УНП в рамках этого запуска и
    поиском в БД для повторных запусков.
    """
    from ..models import Organization

    base_path = os.path.join('website', 'static', 'files', 'spravochniki')
    files = {
        'regular': os.path.join(base_path, 'regulars.xlsx'),
        'coordinator': os.path.join(base_path, 'coordinators.xlsx'),
        'approver': os.path.join(base_path, 'approvers.xlsx')
    }

    existing_orgs = {}
    created_count = 0
    updated_count = 0

    for org_type, file_path in files.items():
        if not os.path.exists(file_path):
            logger.warning(f'No file: {file_path}')
            continue

        try:
            df = pd.read_excel(file_path, header=3)
            df.columns = ['num', 'ynp', 'okpo', 'name']
            df = df.dropna(subset=['ynp', 'name'])
            df['ynp'] = df['ynp'].astype(str).str.strip()
        except Exception as e:
            logger.error(f'Error with file {file_path}: {str(e)}')
            continue

        for _, row in df.iterrows():
            okpo = str(row['okpo']).strip() if pd.notna(row['okpo']) and str(row['okpo']).strip() != '' else ''
            if okpo and okpo != 'nan':
                # С ОКПО — уже обработано обычным fill_organizations().
                continue

            ynp = str(row['ynp']).strip()
            name = str(row['name']).strip()
            if not ynp or ynp == 'nan':
                continue

            org = existing_orgs.get(ynp) or Organization.query.filter_by(ynp=ynp, okpo=None).first()

            if org:
                updated_count += 1
            else:
                org = Organization(
                    full_name=name,
                    ynp=ynp,
                    okpo=None,
                    is_active=True,
                    region_id=None,
                    is_regular=False,
                    is_coordinator=False,
                    is_approver=False,
                    is_region_management=False
                )
                db.session.add(org)
                created_count += 1

            if org_type == 'regular':
                org.is_regular = True
            elif org_type == 'coordinator':
                org.is_coordinator = True
            elif org_type == 'approver':
                org.is_approver = True

            existing_orgs[ynp] = org

    db.session.commit()
    logger.info(
        f'Организации без ОКПО: создано {created_count}, обновлено {updated_count}'
    )


def reset_unlisted_organizations_roles(db):
    """Кнопка «Сбросить роли организаций вне справочников» — у организаций,
    которых нет НИ В ОДНОМ из трёх справочников (regulars/coordinators/
    approvers.xlsx) — ни по ОКПО, ни (для организаций без ОКПО) по УНП —
    снимает is_regular/is_coordinator/is_approver. Такие организации
    могли получить эти флаги вручную через админку, хотя по факту не
    входят ни в один справочник. is_region_management не трогается — он
    выставляется отдельно, по названию, а не по этим файлам.
    """
    from ..models import Organization

    base_path = os.path.join('website', 'static', 'files', 'spravochniki')
    files = [
        os.path.join(base_path, 'regulars.xlsx'),
        os.path.join(base_path, 'coordinators.xlsx'),
        os.path.join(base_path, 'approvers.xlsx'),
    ]

    listed_okpo = set()
    listed_ynp = set()

    for file_path in files:
        if not os.path.exists(file_path):
            logger.warning(f'No file: {file_path}')
            continue

        try:
            df = pd.read_excel(file_path, header=3)
            df.columns = ['num', 'ynp', 'okpo', 'name']
            df = df.dropna(subset=['ynp', 'name'])
        except Exception as e:
            logger.error(f'Error with file {file_path}: {str(e)}')
            continue

        for _, row in df.iterrows():
            okpo = str(row['okpo']).strip() if pd.notna(row['okpo']) and str(row['okpo']).strip() != '' else ''
            if okpo and okpo != 'nan':
                listed_okpo.add(str(int(float(okpo))) if okpo.replace('.', '', 1).isdigit() else okpo)
            else:
                ynp = str(row['ynp']).strip()
                if ynp and ynp != 'nan':
                    listed_ynp.add(ynp)

    reset_count = 0
    organizations = Organization.query.filter(
        db.or_(
            Organization.is_regular == True,
            Organization.is_coordinator == True,
            Organization.is_approver == True,
        )
    ).all()

    for org in organizations:
        okpo = str(org.okpo).strip() if org.okpo else ''
        ynp = str(org.ynp).strip() if org.ynp else ''

        in_files = (okpo and okpo in listed_okpo) or (not okpo and ynp and ynp in listed_ynp)
        if in_files:
            continue

        org.is_regular = False
        org.is_coordinator = False
        org.is_approver = False
        reset_count += 1

    db.session.commit()
    logger.info(f'Роли сброшены у {reset_count} организаций вне справочников')
    return reset_count


def fill_users(db):
    from ..models import User
    
    users_data = [
        # ('', os.getenv('admin_email'), os.getenv('admin_name'), os.getenv('admin_secondname'), os.getenv('admin_patr'), os.getenv('admin_phone'), True, False, 54),
        ('', os.getenv('testuser_email_1'), os.getenv('testuser_name_1'), os.getenv('testuser_secondname_1'), os.getenv('testuser_patr_1'), os.getenv('testuser_phone_1'), False, False, 290),
        ('', os.getenv('testuser_email_2'), os.getenv('testuser_name_2'), os.getenv('testuser_secondname_2'), os.getenv('testuser_patr_2'), os.getenv('testuser_phone_2'), False, False, 290),
        ('', os.getenv('testuserdepart_email_1'), os.getenv('testuserdepart_name_1'), os.getenv('testuserdepart_secondname_1'), os.getenv('testuserdepart_patr_1'), os.getenv('testuserdepart_phone_1'), False, False, 290),
        ('', os.getenv('testuserdepart_email_2'), os.getenv('testuserdepart_name_2'), os.getenv('testuserdepart_secondname_2'), os.getenv('testuserdepart_patr_2'), os.getenv('testuserdepart_phone_2'), False, False, 290),
        ('', 'testauditorMinskobl@gmail.com', 'Иванов', 'Иван', 'Иванович', '+375173385051', False, True, 783),
        ('', 'testauditorGancevichi@gmail.com', 'Иванов', 'Иван', 'Иванович', '+375173385051', False, True, 728),
        ('', 'testauditorNesvig@gmail.com', 'Иванов', 'Иван', 'Иванович', '+375173385051', False, True, 792),
        ('', 'testauditorLidskoePivo@gmail.com', 'Иванов', 'Иван', 'Иванович', '+375173385051', False, True, 411),
    ]

    for post, email, first_name, last_name, patronymic_name, telephone, is_admin, is_auditor, organization_id in users_data:
        if email == os.getenv('testuserdepart_email_1'):
            password = os.getenv('testuserdepart_pass_1')
        elif email == os.getenv('testuserdepart_email_2'):
            password = os.getenv('testuserdepart_pass_2')
        else:
            password = os.getenv('userpass')
        
        user = User(
            post=post,
            email=email,
            first_name=first_name,
            last_name=last_name,
            patronymic_name=patronymic_name,
            telephone=telephone,
            is_admin=is_admin,
            is_auditor=is_auditor,
            organization_id=organization_id,
            password=generate_password_hash(password),
            application_id=get_current_application_id()
        )
        db.session.add(user)
    db.session.commit()
    logger.info(f'Добавлено {len(users_data)} пользователей')


# Единицы измерения — общий справочник DirUnit (таблица units слита в него,
# миграция d1e2f3a4b5c6). Начальные данные ниже по-прежнему ссылаются на
# прежние id из units — LEGACY_UNIT_NAMES переводит их в название DirUnit.
LEGACY_UNIT_NAMES = {
    1: 'т. у. т.', 2: 'т', 3: 'тыс. м3', 4: 'т усл. влажн.', 5: 'плотн. куб. м',
    6: 'тыс. кВт. ч', 7: 'Гкал', 8: 'шт', 9: 'ед.', 10: 'киловатт',
    11: 'Гкал/час', 12: 'п.м', 13: 'м2', 14: 'м2', 15: 'Мвт', 16: '%',
}
# Прежнее написание (units, классификатор направлений) → название в DirUnit.
UNIT_ALIASES = {
    'т у.т.': 'т. у. т.', 'тонн': 'т', 'тыс. куб. м': 'тыс. м3',
    'тыс. кВт · ч': 'тыс. кВт. ч', 'шт.': 'шт', 'Гкал/ч': 'Гкал/час',
    'пог.м': 'п.м', 'кв. м': 'м2',
}


def get_dir_unit(name):
    """Единица DirUnit по названию (с учётом UNIT_ALIASES); нет — создаётся."""
    from website import db
    from ..models import DirUnit
    name = UNIT_ALIASES.get(name.strip(), name.strip())
    unit = DirUnit.query.filter_by(NameUnit=name).order_by(DirUnit.IdUnit).first()
    if not unit:
        unit = DirUnit(CodeUnit=name, NameUnit=name)
        db.session.add(unit)
        db.session.flush()
    return unit


def legacy_unit_id(old_id):
    return None if old_id is None else get_dir_unit(LEGACY_UNIT_NAMES[old_id]).IdUnit


def fill_units(db):
    """Добавляет в DirUnit единицы, нужные направлениям и показателям."""
    for name in sorted(set(LEGACY_UNIT_NAMES.values())):
        get_dir_unit(name)
    db.session.commit()
    logger.info('Единицы измерения направлений и показателей есть в DirUnit')


def fill_directions(db):
    from ..models import Direction
    
    if Direction.query.count() > 0:
        logger.info('Направления уже заполнены')
        return
    
    direction_data = [
        (10, '1011', 'Ввод в эксплуатацию электрогенерирующего оборудования на основе паро- и газотурбинных, парогазовых, турбодетандерных и газопоршневых установок', True, False),
        (11, '1012', 'Передача тепловых нагрузок от ведомственных котельных на теплоэлектроцентрали', True, False),
        (8, '1013', 'Замена неэкономичных котлов и печей с низким коэффициентом полезного действия на более эффективные', True, False),
        (8, '1014', 'Замена газогорелочных устройств на энергоэффективные', True, False),
        (8, '1015', 'Внедрение устройств предотвращения накипеобразования на поверхностях нагрева котлов и другого оборудования (магнитно-импульсные и другие)', True, False),
        (8, '1016', 'Перевод котлов с жидких видов топлива на газ', True, False),
        (8, '1017', 'Внедрение котлов малой мощности вместо незагруженных котлов большой мощности', True, False),
        (8, '1018', 'Внедрение автоматизации процессов горения топлива в котлоагрегатах и другом топливоиспользующем оборудовании', True, False),
        (9, '1019', 'Использование возврата конденсата для нужд котельных', True, False),
        (8, '1020', 'Перевод паровых котлов в водогрейный режим', True, False),
        (8, '1021', 'Реконструкция (модернизация) энергоисточников с переводом в автоматический режим работы', True, False),
        (9, '1099', 'Другие мероприятия по повышению эффективности работы котельных', True, False),
        (12, '1111', 'Децентрализация теплоснабжения с ликвидацией длинных и незагруженных паро- и теплотрасс', True, False),
        (12, '1112', 'Замена изношенных теплотрасс с внедрением эффективных трубопроводов (предварительно изолированных труб)', True, False),
        (8, '1113', 'Внедрение индивидуальных тепловых пунктов вместо центральных тепловых пунктов', True, False),
        (12, '1114', 'Модернизация тепловой изоляции паропроводов, системы отопления, горячего водоснабжения, запорной арматуры', True, False),
        (9, '1115', 'Установка теплоотражающих экранов за радиаторами отопления', True, False),
        (9, '1116', 'Модернизация теплоиспользующего оборудования', True, False),
        (9, '1199', 'Другие мероприятия по оптимизации теплоснабжения', True, False),
        (8, '1211', 'Замена насосного оборудования более энергоэффективным', True, False),
        (8, '1212', 'Замена насосного оборудования в котельных на энергосберегающее меньшей мощности', True, False),
        (8, '1213', 'Замена насосного оборудования в системах водопроводно-канализационного хозяйства на энергосберегающее', True, False),
        (8, '1214', 'Замена повысительных, центробежных насосов на энергосберегающие', True, False),
        (8, '1219', 'Другие мероприятия по замене насосного оборудования более энергоэффективным', True, False),
        (8, '1221', 'Внедрение энергоэффективного вентиляционного оборудования', True, False),
        (8, '1222', 'Децентрализация воздухоснабжения с установкой локальных компрессоров', True, False),
        (8, '1223', 'Децентрализация систем удаления отработанного воздуха с установкой локальных отсосов', True, False),
        (8, '1224', 'Децентрализация холодоснабжения с установкой локальных холодильных установок', True, False),
        (9, '1311', 'Внедрение в производство современных энергоэффективных технологий', True, False),
        (9, '1312', 'Внедрение в производство современных энергоэффективных процессов', True, False),
        (9, '1313', 'Повышение энергоэффективности действующих технологий', True, False),
        (9, '1314', 'Повышение энергоэффективности действующих процессов', True, False),
        (9, '1315', 'Повышение энергоэффективности технологического оборудования', True, False),
        (9, '1316', 'Внедрение в производство современного энергоэффективного оборудования', True, False),
        (9, '1317', 'Внедрение в производство современных энергоэффективных материалов', True, False),
        (8, '1321', 'Замена морально устаревших теплообменников на более эффективные', True, False),
        (14, '1322', 'Модернизация изоляции теплообменников', True, False),
        (8, '1330', 'Внедрение энергоэффективных компрессоров', True, False),
        (8, '1340', 'Замена нагревательного оборудования в пищеблоках, прачечных на энергоэффективное', True, False),
        (8, '1411', 'Внедрение в производство современного энергоэффективного оборудования с увеличением использования электрической энергии и с замещением углеводородного топлива', True, False),
        (8, '1413', 'Реконструкция (модернизация) энергоисточников с переводом на использование электронагрева', True, False),
        (9, '1419', 'Другие мероприятия, направленные на сокращение использования углеводородного топлива и увеличение использования электрической энергии', True, False),
        (9, '1421', 'Автоматизация и роботизация технологических процессов', True, False),
        (9, '1422', 'Внедрение автоматизированной системы управления потреблением энергоресурсов', True, False),
        (9, '1423', 'Мероприятия, направленные на снижение расхода электрической энергии на транспорт в электросетях', True, False),
        (8, '1424', 'Внедрение автоматических систем компенсации реактивной мощности', True, False),
        (8, '1425', 'Внедрение приборов автоматического регулирования в системах тепло-, газо-, и водоснабжения', True, False),
        (8, '1426', 'Внедрение частотно-регулируемых электроприводов на механизмах с переменной нагрузкой (сетевые теплофикационные насосные, канализационные насосные станции, системы водоснабжения, тягодутьевые механизмы котлов и другие)', True, False),
        (9, '1429', 'Другие мероприятия, направленные на автоматизацию процессов в системах энерго-, газо- и водоснабжения', True, False),
        (9, '1521', 'Внедрение автоматических систем управления освещением', True, False),
        (9, '1522', 'Внедрение секционного разделения освещения', True, False),
        (8, '1523', 'Внедрение энергоэффективных светильников уличного освещения', True, False),
        (8, '1524', 'Внедрение энергоэффективных ламп в светильниках уличного освещения', True, False),
        (8, '1525', 'Внедрение энергоэффективных светильников внутреннего освещения', True, False),
        (8, '1526', 'Внедрение энергоэффективных ламп в светильниках внутреннего освещения', True, False),
        (14, '1511', 'Термореновация ограждающих конструкций зданий, сооружений', True, False),
        (14, '1512', 'Термореновация ограждающих конструкций кровли, подвалов', True, False),
        (14, '1513', 'Применение энергоэффективных материалов при модернизации тепловой изоляции промышленных установок и оборудования (котлоагрегатов, холодильников, теплиц, трубопроводов и др.)', True, False),
        (8, '1514', 'Внедрение инфракрасных излучателей для локального обогрева рабочих мест и в технологических процессах', True, False),
        (14, '1515', 'Замена оконных блоков и входных групп на более энергоэффективные', True, False),
        (11, '1610', 'Ввод теплоэлектроцентралей, работающих на местных топливно-энергетических ресурсах  ', False, True),
        (8, '1621', 'Ввод новых котлов и другого топливоиспользующего оборудования, работающего на топливной щепе', False, True),
        (8, '1622', 'Ввод новых котлов и другого топливоиспользующего оборудования, работающего на древесных пеллетах (гранулах, брикетах) ', False, True),
        (8, '1623', 'Ввод новых котлов и другого топливоиспользующего оборудования, работающего на отходах деревообработки, лесозаготовок, сельскохозяйственной деятельности ', False, True),
        (8, '1624', 'Ввод новых котлов и другого топливоиспользующего оборудования, работающего на торфяном топливе ', False, True),
        (8, '1625', 'Ввод новых котлов и другого топливоиспользующего оборудования, работающего на твердых коммунальных отходах, включая RDF-топливо', False, True),
        (8, '1626', 'Ввод новых котлов и другого топливоиспользующего оборудования, работающего на прочих местных топливно-энергетических ресурсах ', False, True),
        (8, '1631', 'Ввод энергогенерирующего и технологического оборудования, работающего с использованием отходов деревообработки и лесозаготовок ', False, True),
        (8, '1632', 'Ввод энергогенерирующего и технологического оборудования, работающего с использованием отходов сельскохозяйственной деятельности', False, True),
        (8, '1641', 'Реконструкция (модернизация) энергоисточников с переводом на использование топливной щепы', False, True),
        (8, '1642', 'Реконструкция (модернизация) энергоисточников с переводом на использование древесных пеллетов, гранул', False, True),
        (8, '1643', 'Реконструкция (модернизация) энергоисточников с переводом на использование отходов деревообработки, лесозаготовок, сельскохозяйственной деятельности', False, True),
        (8, '1644', 'Реконструкция (модернизация) энергоисточников с переводом на использование торфяного топлива', False, True),
        (8, '1645', 'Реконструкция (модернизация) энергоисточников с переводом на использование прочих местных топливно-энергетических ресурсов', False, True),
        (8, '1651', 'Внедрение мероприятий по увеличению использования энергии воды', True, True),
        (8, '1652', 'Внедрение мероприятий по увеличению использования энергии ветра', True, True),
        (8, '1653', 'Внедрение мероприятий по увеличению использования энергии солнца', True, True),
        (8, '1654', 'Внедрение мероприятий по увеличению использования геотермальных источников энергии', True, True),
        (8, '1655', 'Внедрение мероприятий по установке тепловых насосов, использующих энергию из окружающей среды', True, True),
        (8, '1656', 'Внедрение биогазовых установок', False, True),
        (9, '1699', 'Другие мероприятия по увеличению использования местных топливно-энергетических ресурсов', False, True),
        (8, '1710', 'Утилизация тепловых вторичных энергетических ресурсов', True, False),
        (8, '1721', 'Внедрение тепловых насосов компрессорного типа в системах теплоснабжения и холодоснабжения', True, False),
        (8, '1722', 'Установка абсорбционных бромисто-литиевых тепловых насосов в системах теплоснабжения и холодоснабжения', True, False),
        (8, '1810', 'Ввод энергогенерирующего и технологического оборудования, работающего с использованием вторичных энергетических ресурсов избыточного давления', True, False),
        (9, '1900', 'Прочие мероприятия по повышению эффективности использования топливно-энергетических ресурсов', True, False),
        
        (None, '0001', 'Январь-Март', True, False),
        (None, '0002', 'Январь-Июнь', True, False),
        (None, '0003', 'Январь-Сентябрь', True, False),
        (None, '0004', 'Январь-Декабрь', True, False),
        (None, '0001', 'Январь-Март', False, True),
        (None, '0002', 'Январь-Июнь', False, True),
        (None, '0003', 'Январь-Сентябрь', False, True),
        (None, '0004', 'Январь-Декабрь', False, True)
    ]

    for id_unit, code, name, is_econom, is_increase in direction_data:
        direction = Direction(
            id_unit=legacy_unit_id(id_unit),
            code=code,
            name=name,
            is_econom=is_econom,
            is_increase=is_increase
        )
        db.session.add(direction)
    db.session.commit()
    logger.info(f'Добавлено {len(direction_data)} направлений')


# Официальный «Перечень направлений энергосбережения» — приложение 1
# к Указаниям по заполнению формы 4-энергосбережение (Госстандарт),
# утверждено постановлением Белстата от 12.08.2022 № 69. Используется
# функцией sync_directions_with_classifier ниже, чтобы привести таблицу
# directions к точному соответствию документу (исходный fill_directions
# выше — старый одноразовый сидер с ручными неточностями: часть кодов
# додумана и отсутствует в документе, часть официальных кодов пропущена
# или слита с соседними — например, код 1627 «древесные брикеты» когда-то
# просто дописали в скобках к названию 1622 вместо отдельной строки).
# Единица измерения — по документу; код-строка и экономия/увеличение —
# как в пп. 18-19 Указаний (1651-1655 — «двойной эффект», оба флага True).
DIRECTIONS_CLASSIFIER = [
    ('1011', 'Ввод в эксплуатацию электрогенерирующего оборудования на основе паро- и газотурбинных, парогазовых, турбодетандерных и газопоршневых установок', 'киловатт', True, False),
    ('1012', 'Передача тепловых нагрузок от ведомственных котельных на теплоэлектроцентрали', 'Гкал/ч', True, False),
    ('1013', 'Замена неэкономичных котлов и печей с низким коэффициентом полезного действия на более эффективные', 'шт.', True, False),
    ('1014', 'Замена газогорелочных устройств на энергоэффективные', 'шт.', True, False),
    ('1015', 'Внедрение устройств предотвращения накипеобразования на поверхностях нагрева котлов и другого оборудования (магнитно-импульсные и другие)', 'шт.', True, False),
    ('1016', 'Перевод котлов с жидких видов топлива на газ', 'шт.', True, False),
    ('1017', 'Внедрение котлов малой мощности вместо незагруженных котлов большой мощности', 'шт.', True, False),
    ('1018', 'Внедрение автоматизации процессов горения топлива в котлоагрегатах и другом топливоиспользующем оборудовании', 'шт.', True, False),
    ('1019', 'Использование возврата конденсата для нужд котельных', 'ед.', True, False),
    ('1020', 'Перевод паровых котлов в водогрейный режим', 'шт.', True, False),
    ('1021', 'Реконструкция (модернизация) энергоисточников с переводом в автоматический режим работы', 'шт.', True, False),
    ('1111', 'Децентрализация теплоснабжения с ликвидацией длинных и незагруженных паро- и теплотрасс', 'пог.м', True, False),
    ('1112', 'Замена изношенных теплотрасс с внедрением эффективных трубопроводов (предварительно изолированных труб)', 'пог.м', True, False),
    ('1113', 'Внедрение индивидуальных тепловых пунктов вместо центральных тепловых пунктов', 'шт.', True, False),
    ('1114', 'Модернизация тепловой изоляции паропроводов, системы отопления, горячего водоснабжения, запорной арматуры', 'пог.м', True, False),
    ('1115', 'Установка теплоотражающих экранов за радиаторами отопления', 'шт.', True, False),
    ('1116', 'Модернизация теплоиспользующего оборудования', 'ед.', True, False),
    ('1211', 'Замена насосного оборудования более энергоэффективным', 'шт.', True, False),
    ('1221', 'Внедрение энергоэффективного вентиляционного оборудования', 'шт.', True, False),
    ('1222', 'Децентрализация воздухоснабжения с установкой локальных компрессоров', 'шт.', True, False),
    ('1223', 'Децентрализация систем удаления отработанного воздуха с установкой локальных отсосов', 'шт.', True, False),
    ('1224', 'Децентрализация холодоснабжения с установкой локальных холодильных установок', 'шт.', True, False),
    ('1311', 'Внедрение в производство современных энергоэффективных технологий и процессов', 'шт.', True, False),
    ('1313', 'Повышение энергоэффективности действующих технологий и процессов', 'шт.', True, False),
    ('1316', 'Внедрение в производство современного энергоэффективного оборудования', 'шт.', True, False),
    ('1317', 'Внедрение в производство современных энергоэффективных материалов', 'шт.', True, False),
    ('1321', 'Замена морально устаревших теплообменников на более эффективные', 'шт.', True, False),
    ('1322', 'Модернизация изоляции теплообменников', 'м2', True, False),
    ('1330', 'Внедрение энергоэффективных компрессоров', 'шт.', True, False),
    ('1340', 'Замена нагревательного оборудования в пищеблоках, прачечных на энергоэффективное', 'шт.', True, False),
    ('1411', 'Внедрение в производство современного энергоэффективного оборудования с увеличением использования электрической энергии и с замещением углеводородного топлива', 'шт.', True, False),
    ('1413', 'Реконструкция (модернизация) энергоисточников с переводом на использование электронагрева', 'шт.', True, False),
    ('1421', 'Автоматизация и роботизация технологических процессов', 'ед.', True, False),
    ('1422', 'Внедрение автоматизированной системы управления потреблением энергоресурсов', 'ед.', True, False),
    ('1423', 'Мероприятия, направленные на снижение расхода электрической энергии на транспорт в электросетях', 'ед.', True, False),
    ('1424', 'Внедрение автоматических систем компенсации реактивной мощности', 'шт.', True, False),
    ('1425', 'Внедрение приборов автоматического регулирования в системах тепло-, газо-, и водоснабжения', 'шт.', True, False),
    ('1426', 'Внедрение частотно-регулируемых электроприводов на механизмах с переменной нагрузкой (сетевые теплофикационные насосные, канализационные насосные станции, системы водоснабжения, тягодутьевые механизмы котлов и другие)', 'шт.', True, False),
    ('1511', 'Термореновация ограждающих конструкций зданий, сооружений', 'м2', True, False),
    ('1512', 'Термореновация ограждающих конструкций кровли, подвалов', 'м2', True, False),
    ('1513', 'Применение энергоэффективных материалов при модернизации тепловой изоляции промышленных установок и оборудования (котлоагрегатов, холодильников, теплиц, трубопроводов и др.)', 'м2', True, False),
    ('1514', 'Внедрение инфракрасных излучателей для локального обогрева рабочих мест и в технологических процессах', 'шт.', True, False),
    ('1515', 'Замена оконных блоков и входных групп на более энергоэффективные', 'м2', True, False),
    ('1521', 'Внедрение автоматических систем управления освещением', 'шт.', True, False),
    ('1522', 'Внедрение секционного разделения освещения', 'шт.', True, False),
    ('1523', 'Внедрение энергоэффективных светильников уличного освещения', 'шт.', True, False),
    ('1524', 'Внедрение энергоэффективных ламп в светильниках уличного освещения', 'шт.', True, False),
    ('1525', 'Внедрение энергоэффективных светильников внутреннего освещения', 'шт.', True, False),
    ('1526', 'Внедрение энергоэффективных ламп в светильниках внутреннего освещения', 'шт.', True, False),
    ('1621', 'Ввод нового энергоисточника, работающего на топливной щепе', 'шт.', False, True),
    ('1622', 'Ввод нового энергоисточника, работающего на древесных пеллетах, гранулах', 'шт.', False, True),
    ('1623', 'Ввод нового энергоисточника, работающего на отходах деревообработки, лесозаготовок, сельскохозяйственной деятельности', 'шт.', False, True),
    ('1624', 'Ввод нового энергоисточника, работающего на торфяном топливе', 'шт.', False, True),
    ('1625', 'Ввод нового энергоисточника, работающего на твердых коммунальных отходах, включая RDF-топливо', 'шт.', False, True),
    ('1626', 'Ввод нового энергоисточника, работающего на прочих местных топливно-энергетических ресурсах', 'шт.', False, True),
    ('1627', 'Ввод нового энергоисточника, работающего на древесных брикетах', 'шт.', False, True),
    ('1641', 'Реконструкция (модернизация) энергоисточников с переводом на использование топливной щепы', 'шт.', False, True),
    ('1642', 'Реконструкция (модернизация) энергоисточников с переводом на использование древесных пеллетов, гранул', 'шт.', False, True),
    ('1643', 'Реконструкция (модернизация) энергоисточников с переводом на использование отходов деревообработки, лесозаготовок, сельскохозяйственной деятельности', 'шт.', False, True),
    ('1644', 'Реконструкция (модернизация) энергоисточников с переводом на использование торфяного топлива', 'шт.', False, True),
    ('1645', 'Реконструкция (модернизация) энергоисточников с переводом на использование прочих местных топливно-энергетических ресурсов', 'шт.', False, True),
    ('1646', 'Реконструкция (модернизация) энергоисточников с переводом на использование древесных брикетов', 'шт.', False, True),
    ('1651', 'Внедрение мероприятий по увеличению использования энергии воды', 'шт.', True, True),
    ('1652', 'Внедрение мероприятий по увеличению использования энергии ветра', 'шт.', True, True),
    ('1653', 'Внедрение мероприятий по увеличению использования энергии солнца', 'шт.', True, True),
    ('1654', 'Внедрение мероприятий по увеличению использования геотермальных источников энергии', 'шт.', True, True),
    ('1655', 'Внедрение мероприятий по установке тепловых насосов, использующих энергию из окружающей среды', 'шт.', True, True),
    ('1656', 'Внедрение биогазовых установок', 'шт.', False, True),
    ('1699', 'Другие мероприятия по увеличению использования местных топливно-энергетических ресурсов', 'ед.', False, True),
    ('1710', 'Утилизация тепловых вторичных энергетических ресурсов', 'шт.', True, False),
    ('1721', 'Внедрение тепловых насосов компрессорного типа в системах теплоснабжения и холодоснабжения', 'шт.', True, False),
    ('1722', 'Установка абсорбционных бромисто-литиевых тепловых насосов в системах теплоснабжения и холодоснабжения', 'шт.', True, False),
    ('1810', 'Ввод энергогенерирующего и технологического оборудования, работающего с использованием вторичных энергетических ресурсов избыточного давления', 'шт.', True, False),
    ('1900', 'Прочие мероприятия по повышению эффективности использования топливно-энергетических ресурсов', 'ед.', True, False),
]

# Коды «0001»-«0004» — служебные квартальные периоды плана (см. PlanEvents
# в plan_bp.py), а не направления энергосбережения из документа — синхронизация
# их не трогает ни при обновлении, ни при удалении лишнего.
_DIRECTIONS_PERIOD_CODES = ('0001', '0002', '0003', '0004')


def sync_directions_with_classifier(db):
    """Полностью приводит справочник directions к официальному перечню
    направлений энергосбережения (DIRECTIONS_CLASSIFIER выше): создаёт
    недостающие коды, обновляет название/единицу/признаки экономии-увеличения
    у существующих, если они разошлись с документом, и убирает коды, которых
    в документе нет вовсе (накопились за время ручных правок сидера).

    Удаление «лишних» кодов не должно портить уже заведённые мероприятия —
    если на код всё ещё ссылается Event (внешний ключ не даст удалить
    строку), вместо жёсткого удаления направление просто помечается
    закрытым (DateEnd = сейчас), чтобы оно пропало из выбора при добавлении
    новых мероприятий (см. фильтр DateEnd.is_(None) в plan_bp.py), а старые
    мероприятия и история остаются как есть.

    Возвращает словарь со счётчиками для ответа в админке.
    """
    from ..models import Direction

    unit_cache = {}

    def get_or_create_unit(name):
        if name not in unit_cache:
            unit_cache[name] = get_dir_unit(name)
        return unit_cache[name]

    created = updated = unchanged = 0

    existing_by_code = {
        d.code: d
        for d in Direction.query.filter(Direction.code.notin_(_DIRECTIONS_PERIOD_CODES)).all()
    }

    canonical_codes = set()
    for code, name, unit_name, is_econom, is_increase in DIRECTIONS_CLASSIFIER:
        canonical_codes.add(code)
        unit = get_or_create_unit(unit_name)
        direction = existing_by_code.get(code)

        if direction is None:
            direction = Direction(code=code)
            db.session.add(direction)
            direction.name = name
            direction.id_unit = unit.IdUnit
            direction.is_econom = is_econom
            direction.is_increase = is_increase
            direction.DateEnd = None
            created += 1
            continue

        changed = (
            direction.name != name
            or direction.id_unit != unit.IdUnit
            or direction.is_econom != is_econom
            or direction.is_increase != is_increase
            or direction.DateEnd is not None
        )
        if changed:
            direction.name = name
            direction.id_unit = unit.IdUnit
            direction.is_econom = is_econom
            direction.is_increase = is_increase
            direction.DateEnd = None
            updated += 1
        else:
            unchanged += 1

    deleted = retired = 0
    extra_directions = [d for code, d in existing_by_code.items() if code not in canonical_codes]
    db.session.flush()

    for direction in extra_directions:
        savepoint = db.session.begin_nested()
        try:
            db.session.delete(direction)
            savepoint.commit()
            deleted += 1
        except Exception:
            savepoint.rollback()
            direction.DateEnd = current_utc_time()
            retired += 1

    db.session.commit()
    logger.info(
        f'Синхронизация направлений с классификатором: создано {created}, '
        f'обновлено {updated}, без изменений {unchanged}, удалено лишних {deleted}, '
        f'закрыто (используются в мероприятиях) {retired}'
    )
    return {
        'created': created,
        'updated': updated,
        'unchanged': unchanged,
        'deleted': deleted,
        'retired': retired,
    }


def fill_indicators(db):
    from ..models import Indicator
    from website.utils.plans import to_decimal_3
    
    if Indicator.query.count() > 0:
        logger.info('Индикаторы уже заполнены')
        return
    
    # Коды строк соответствуют таблице "КОДЫ строк для enPlans" (были
    # изменены — см. миграцию c776c34b880a в common_models).
    indicator_data = [
        (1, '1101', 'Котельно-печное топливо (КПТ), израсходовано всего, в том числе:', 1.000, True, 1, 1, False, False),
        (3, '1090', 'газ природный', 1.150, False, 1, 2, False, False),
        (2, '1050', 'мазут топочный', 1.370, False, 1, 3, False, False),
        (2, '1040', 'топливо печное бытовое', 1.450, False, 1, 4, False, False),
        (2, '1660', 'кокс металлургический, коксик и коксовая мелочь', 0.990, False, 1, 5, False, False),
        (2, '1075', 'кокс нефтяной', 1.130, False, 1, 6, False, False),
        (2, '1160', 'уголь и продукты переработки угля', 0.814, False, 1, 7, False, False),
        (2, '1150', 'газы углеводородные сжиженные', 1.570, False, 1, 8, False, False),
        (2, '1060', 'газы углеводородные нефтепереработки', 1.500, False, 1, 9, False, False),
        (1, '1750', 'метано-водородная фракция производства полиэтилена', 1.000, False, 1, 10, False, False),
        (1, '1790', 'отработанные нефтепродукты', 1.000, False, 1, 11, False, False),
        (3, '1110', 'газ природный попутный', 1.300, False, 1, 12, True, False),
        (4, '1620', 'торф топливный фрезерный', 0.340, False, 1, 13, True, False),
        (4, '1630', 'торф топливный кусковой', 0.340, False, 1, 13, True, False),
        (4, '1640', 'брикеты и полубрикеты торфяные', 0.600, False, 1, 14, True, False),
        (1, '1794', 'использованные автопокрышки', 1.000, False, 1, 15, True, False),
        (1, '1745', 'биогаз', 1.000, False, 1, 16, False, True),
        (5, '1690', 'дрова', 0.228, False, 1, 17, False, True),
        (5, '1680', 'топливная щепа', 0.187, False, 1, 18, False, True),
        (1, '1742', 'древесные гранулы, пеллеты', 1.000, False, 1, 19, False, True),
        (1, '1744', 'древесные брикеты', 1.000, False, 1, 20, False, True),
        (1, '1785', 'RDF-топливо', 1.000, False, 1, 21, False, True),
        (1, '1730', 'отходы лесозаготовок и деревообработки', 1.000, False, 1, 22, False, True),
        (1, '1740', 'отходы сельскохозяйственной деятельности и прочие виды природного топлива', 1.000, False, 1, 23, False, True),
        (1, '1780', 'сульфатные и сульфитные щелока целлюлозно-бумажной промышленности', 1.000, False, 1, 24, False, True),
        (1, '1710', 'прочие отходы', 1.000, False, 1, 25, False, False),
        (1, '1700', 'прочие виды топлива', 1.000, False, 1, 26, False, False),
        (1, '1796', 'из него местные виды топлива и отходы', 1.000, True, 1.1, 3, False, False),
        (1, '1797', 'из них возобновляемые', 1.000, True, 1.2, 4, False, False),
        (6, '1105', 'Электроэнергия, израсходовано всего', 0.123, True, 2, 5, False, False),
        (6, '1405', 'Электроэнергия, выработанная собственными энергоисточниками, в том числе:', 0.123, True, 2, 6, False, False),
        (6, '1425', 'энергия воды, ветра, солнца, геотермальных источников', 0.123, True, 2, 7, False, False),
        (7, '1104', 'Теплоэнергия, израсходовано всего', 0.143, True, 3, 8, False, False),
        (7, '1404', 'Теплоэнергия, произведенная собственными энергоисточниками, в том числе:', 0.143, True, 3, 9, False, False),
        (7, '1424', 'энергия воды, ветра, солнца, геотермальных источников', 0.143, True, 3, 10, False, False),
        (1, '260', 'Суммарное потребление ТЭР', 1.000, True, 4, 11, False, False),
        (1, '9999', 'Годовая экономия ТЭР от энергосберегающих мероприятий всего', 1.000, True, 5, 12, False, False),
        (1, '9900', 'Ожидаемая экономия ТЭР от внедрения мероприятий в текущем году', 1.000, True, 5, 13, False, False),
        (1, '9910', 'Экономия ТЭР от мероприятий предыдущего года внедрения, в том числе:', 1.000, True, 5, 14, False, False),
        (1, '9911', 'январь-март', 1.000, True, 5, 15, False, False),
        (1, '9912', 'январь-июнь', 1.000, True, 5, 16, False, False),
        (1, '9913', 'январь-сентябрь', 1.000, True, 5, 17, False, False),
        (1, '9914', 'январь-декабрь', 1.000, True, 5, 18, False, False),
        (16, '9915', 'Целевой показатель энергосбережения', 1.000, True, 6, 19, False, False),
        (16, '9916', 'Целевой показатель по доле местных ТЭР в КПТ', 1.000, True, 7, 20, False, False),
        (16, '9917', 'Целевой показатель по доле возобновляемых источников энергии в КПТ', 1.000, True, 8, 21, False, False)
    ]

    # Показатели, которые считаются автоматически (см. update_plan_indicators
    # в website/utils/plans.py) — их нельзя удалить/отредактировать вручную.
    computed_codes = {'260', '9900', '9999', '1101', '1797', '1796', '9915', '9916', '9917', '9910'}
    # Рост значения относительно отчёта — это хорошо (доля местных/
    # возобновляемых ТЭР). Для группы 1 берём is_local самой строки.
    higher_is_better_codes = {'1796', '1797', '9916', '9917', '1425', '1424'}
    # "Прочие" — требуют категории топлива и своего наименования,
    # можно добавить несколько.
    custom_codes = {'1710', '1700'}

    for IdUnit, CodeIndicator, NameIndicator, CoeffToTut, IsMandatory, Group, RowN, is_local, is_renewable in indicator_data:
        higher_is_better = True if CodeIndicator in higher_is_better_codes else (is_local if Group == 1 else None)
        indicator = Indicator(
            id_unit=legacy_unit_id(IdUnit),
            code=CodeIndicator,
            name=NameIndicator,
            CoeffToTut=to_decimal_3(CoeffToTut),
            IsMandatory=IsMandatory,
            Group=Group,
            is_computed=CodeIndicator in computed_codes,
            higher_is_better=higher_is_better,
            is_custom=CodeIndicator in custom_codes,
            RowN=RowN,
            is_local=is_local,
            is_renewable=is_renewable
        )
        db.session.add(indicator)
    db.session.commit()
    logger.info(f'Добавлено {len(indicator_data)} индикаторов')


def fill_news(db):
    from ..models import News

    news_data = [
        ('Начало тестирования', 
         'EnPlans - инструмент для управления энергосбережением. Начинаем тестирование системы, которая автоматизирует создание планов мероприятий, контроль их исполнения и подготовку аналитики по энергоэффективности организаций. Перед началом работы ознакомьтесь с руководством пользователя в разделе Помощь.', 
         'update_v2.png', 
         True, 
         current_utc_time(), 
         1),
    ]

    for title, text, img_name, is_published, published_at, views_count in news_data:
        news = News(
            title=title,
            text=text,
            img_name=img_name,
            is_published=is_published,
            published_at=published_at,
            views_count=views_count,
            application_id=get_current_application_id(),
        )
        db.session.add(news)
    db.session.commit()
    logger.info(f'Добавлено {len(news_data)} новостей')


@db_bp.route('/fill-all-data', methods=['POST'])
@csrf.exempt
def fill_database_route():
    from flask import current_app
    from flask_login import current_user
    from website import db

    if not current_user.is_authenticated or not getattr(current_user, 'is_admin', False):
        return jsonify({'success': False, 'message': 'Требуются права администратора'}), 403

    try:
        # fill_users(db)
        fill_units(db)
        fill_directions(db)
        fill_indicators(db)
        fill_news(db)
        fill_organizations(db)

        return jsonify({
            'success': True,
            'message': 'База данных успешно заполнена'
        }), 200
    except Exception as e:
        db.session.rollback()
        logger.error(f'Ошибка при заполнении базы данных: {str(e)}')
        return jsonify({
            'success': False,
            'message': f'Ошибка: {str(e)}'
        }), 500


@db_bp.route('/fill-remaining-organizations', methods=['POST'])
@csrf.exempt
def fill_remaining_organizations_route():
    from flask_login import current_user
    from website import db

    if not current_user.is_authenticated or not getattr(current_user, 'is_admin', False):
        return jsonify({'success': False, 'message': 'Требуются права администратора'}), 403

    try:
        fill_remaining_organizations(db)
        return jsonify({
            'success': True,
            'message': 'Остальные организации (без ОКПО) добавлены'
        }), 200
    except Exception as e:
        db.session.rollback()
        logger.error(f'Ошибка при добавлении остальных предприятий: {str(e)}')
        return jsonify({
            'success': False,
            'message': f'Ошибка: {str(e)}'
        }), 500


@db_bp.route('/reset-unlisted-organizations-roles', methods=['POST'])
@csrf.exempt
def reset_unlisted_organizations_roles_route():
    from flask_login import current_user
    from website import db

    if not current_user.is_authenticated or not getattr(current_user, 'is_admin', False):
        return jsonify({'success': False, 'message': 'Требуются права администратора'}), 403

    try:
        reset_count = reset_unlisted_organizations_roles(db)
        return jsonify({
            'success': True,
            'message': f'Роли сброшены у {reset_count} организаций вне справочников'
        }), 200
    except Exception as e:
        db.session.rollback()
        logger.error(f'Ошибка при сбросе ролей организаций: {str(e)}')
        return jsonify({
            'success': False,
            'message': f'Ошибка: {str(e)}'
        }), 500


@db_bp.route('/sync-directions', methods=['POST'])
@csrf.exempt
def sync_directions_route():
    """Кнопка в админке «Синхронизировать направления энергосбережения» —
    полностью приводит directions к официальному перечню (приложение 1
    к Указаниям по форме 4-энергосбережение (Госстандарт), см.
    DIRECTIONS_CLASSIFIER и sync_directions_with_classifier выше)."""
    from flask_login import current_user
    from website import db

    if not current_user.is_authenticated or not getattr(current_user, 'is_admin', False):
        return jsonify({'success': False, 'message': 'Требуются права администратора'}), 403

    try:
        stats = sync_directions_with_classifier(db)
        message = (
            f"Готово: создано {stats['created']}, обновлено {stats['updated']}, "
            f"без изменений {stats['unchanged']}, удалено лишних {stats['deleted']}"
        )
        if stats['retired']:
            message += (
                f", закрыто как неактуальные {stats['retired']} "
                f"(используются в уже заведённых мероприятиях — не удалены, чтобы их не сломать)"
            )
        return jsonify({'success': True, 'message': message}), 200
    except Exception as e:
        db.session.rollback()
        logger.error(f'Ошибка при синхронизации направлений: {str(e)}')
        return jsonify({
            'success': False,
            'message': f'Ошибка: {str(e)}'
        }), 500


@db_bp.route('/upload-statistics', methods=['POST'])
@csrf.exempt
def upload_statistics_route():
    """Загрузка статистики отдельным архивом (ZIP) из панели администратора.
    Каждый файл внутри должен соблюдать формат имени, который разбирает
    website.utils.stat_parse (окпо и год в имени, тип отчёта — по содержимому)."""
    from flask_login import current_user
    from website import db
    from website.utils.stat_import import import_stat_archive

    if not current_user.is_authenticated or not getattr(current_user, 'is_admin', False):
        return jsonify({'success': False, 'message': 'Требуются права администратора'}), 403

    archive = request.files.get('archive')
    if not archive or not archive.filename:
        return jsonify({'success': False, 'message': 'Не выбран архив'}), 400
    if not archive.filename.lower().endswith('.zip'):
        return jsonify({'success': False, 'message': 'Ожидается ZIP-архив'}), 400

    try:
        result = import_stat_archive(archive.stream, db, uploaded_by_id=current_user.id)
    except ValueError as e:
        return jsonify({'success': False, 'message': str(e)}), 400
    except Exception as e:
        db.session.rollback()
        logger.error(f'Ошибка при импорте архива статистики: {str(e)}')
        return jsonify({'success': False, 'message': f'Ошибка: {str(e)}'}), 500

    imported, skipped, errors = result['imported'], result['skipped'], result['errors']
    logger.info(
        f'Импорт статистики из архива {archive.filename}: '
        f'{len(imported)} загружено, {len(skipped)} пропущено, {len(errors)} ошибок'
    )

    message = f'Загружено отчётов: {len(imported)}'
    if skipped:
        message += f', пропущено файлов: {len(skipped)}'
    if errors:
        message += f', ошибок: {len(errors)} — {"; ".join(errors[:3])}'
        if len(errors) > 3:
            message += '…'

    return jsonify({
        'success': not errors or bool(imported),
        'message': message,
        'imported': imported,
        'skipped': skipped,
        'errors': errors,
    }), 200


def _stat_upload_file(field='file'):
    """Общие проверки для загрузки файла статистики из админ-панели.
    Возвращает (file, None) или (None, response)."""
    from flask_login import current_user

    if not current_user.is_authenticated or not getattr(current_user, 'is_admin', False):
        return None, (jsonify({'success': False, 'message': 'Требуются права администратора'}), 403)
    file = request.files.get(field)
    if not file or not file.filename:
        return None, (jsonify({'success': False, 'message': 'Не выбран файл'}), 400)
    if not file.filename.lower().endswith(('.xlsx', '.xlsm')):
        return None, (jsonify({'success': False, 'message': 'Ожидается файл Excel (.xlsx)'}), 400)
    return file, None


@db_bp.route('/upload-statistics/12-tek', methods=['POST'])
@csrf.exempt
def upload_12tek_route():
    """Загрузка сводного файла 12-ТЭК (несколько организаций в одном файле,
    ОКПО — в колонке слева от наименования). Данные организаций, которых
    нет в справочнике, не загружаются."""
    import io
    from flask_login import current_user
    from website import db
    from website.utils.stat_import import import_12tek_file
    from website.utils.stat_parse import StatParseError

    file, error = _stat_upload_file()
    if error:
        return error

    try:
        result = import_12tek_file(io.BytesIO(file.read()), db, uploaded_by_id=current_user.id)
    except StatParseError as e:
        return jsonify({'success': False, 'message': str(e)}), 400
    except Exception as e:
        logger.error(f'Ошибка при импорте 12-ТЭК из {file.filename}: {str(e)}')
        return jsonify({'success': False, 'message': f'Ошибка: {str(e)}'}), 500

    imported, not_found, empty = result['imported'], result['not_found'], result['empty']
    logger.info(
        f'Импорт 12-ТЭК {file.filename} ({result["year"]}): загружено {len(imported)}, '
        f'нет в справочнике {len(not_found)}, без данных {len(empty)}'
    )

    message = f'12-ТЭК за {result["year"]} год: загружено организаций — {len(imported)}'
    if not_found:
        message += (f', не найдено в справочнике — {len(not_found)} '
                    f'(например: {"; ".join(f"{okpo} {name}" for okpo, name in not_found[:3])}'
                    f'{"…" if len(not_found) > 3 else ""})')
    if empty:
        message += f', без данных — {len(empty)}'

    return jsonify({
        'success': bool(imported),
        'message': message,
        'year': result['year'],
        'imported': imported,
        'not_found': [{'okpo': o, 'name': n} for o, n in not_found],
        'empty': empty,
    }), 200


@db_bp.route('/upload-statistics/4-tek', methods=['POST'])
@csrf.exempt
def upload_4tek_route():
    """Заготовка под загрузку 4-ТЭК — формат файла ещё не согласован."""
    file, error = _stat_upload_file()
    if error:
        return error
    return jsonify({'success': False, 'message': 'Загрузка 4-ТЭК пока не поддерживается'}), 200


_TRANSLIT_MAP = {
    'а': 'a', 'б': 'b', 'в': 'v', 'г': 'g', 'д': 'd', 'е': 'e', 'ё': 'e',
    'ж': 'zh', 'з': 'z', 'и': 'i', 'й': 'i', 'к': 'k', 'л': 'l', 'м': 'm',
    'н': 'n', 'о': 'o', 'п': 'p', 'р': 'r', 'с': 's', 'т': 't', 'у': 'u',
    'ф': 'f', 'х': 'h', 'ц': 'c', 'ч': 'ch', 'ш': 'sh', 'щ': 'sch', 'ъ': '',
    'ы': 'y', 'ь': '', 'э': 'e', 'ю': 'yu', 'я': 'ya',
}


def _slugify_ru(text):
    """Транслитерация кириллицы в латиницу для читаемого email (например
    «Брестское областное управление...» -> «brestskoe»). Берёт только первое
    осмысленное слово названия, отбрасывая общие слова вроде «областное»/
    «управление»/«по»/«надзору» и т.п., чтобы email не был гигантским."""
    import re
    stopwords = {
        'областное', 'управление', 'по', 'надзору', 'за', 'рациональным',
        'использованием', 'тэр', 'государственное', 'учреждение', 'г',
    }
    words = re.findall(r'[А-Яа-яЁё]+', text.lower())
    meaningful = [w for w in words if w not in stopwords]
    source_words = meaningful or words or ['org']

    slug_parts = []
    for word in source_words[:2]:
        slug_parts.append(''.join(_TRANSLIT_MAP.get(ch, ch) for ch in word))
    slug = '-'.join(p for p in slug_parts if p)
    return slug or 'org'


def _make_test_account(db, org, email_prefix, role_label, used_slugs, app_id, password_hash):
    """Создаёт тестовый аккаунт (is_auditor=True) для организации `org`,
    кладёт его в сессию. `role_label` (например «Согласовывающая
    организация») сохраняется в отчество — просто чтобы в списке
    пользователей было видно, зачем аккаунт."""
    from website.models import User

    base_slug = _slugify_ru(org.full_name)
    slug = base_slug
    suffix = 2
    while slug in used_slugs:
        slug = f'{base_slug}-{suffix}'
        suffix += 1
    used_slugs.add(slug)

    user = User(
        email=f'test.{email_prefix}.{slug}@test.local',
        password=password_hash,
        first_name='Тест',
        last_name='Проверяющий',
        patronymic_name=role_label,
        telephone='+375291234567',
        post='Проверяющий',
        is_auditor=True,
        organization_id=org.id,
        application_id=app_id,
    )
    db.session.add(user)
    return user


@db_bp.route('/create-test-auditors', methods=['POST'])
@csrf.exempt
def create_test_auditors_route():
    """Кнопка в админке «Создать тестовых проверяющих»: пересоздаёт тестовые
    аккаунты-проверяющие (is_auditor=True), по одному на каждое региональное
    управление (Organization.is_region_management=True). Сначала удаляет
    ВСЕ ранее созданные этой кнопкой тестовые аккаунты (email вида
    test.auditor.*@test.local), затем создаёт заново — так в email попадает
    актуальное, читаемое название управления. Пароль у всех — 12345678."""
    from flask_login import current_user
    from website import db
    from website.models import User, Organization

    if not current_user.is_authenticated or not getattr(current_user, 'is_admin', False):
        return jsonify({'success': False, 'message': 'Требуются права администратора'}), 403

    app_id = get_current_application_id()
    password_hash = generate_password_hash('12345678')

    deleted = User.query.filter(
        User.application_id == app_id,
        User.email.like('test.auditor.%@test.local'),
    ).delete(synchronize_session=False)

    region_orgs = Organization.query.filter_by(is_region_management=True).all()
    if not region_orgs:
        db.session.commit()
        return jsonify({'success': False, 'message': 'В справочнике нет организаций с флагом «Региональное управление»'}), 400

    created = 0
    used_slugs = set()
    for org in region_orgs:
        region_name = org.region.name if org.region else org.full_name
        _make_test_account(db, org, 'auditor', region_name, used_slugs, app_id, password_hash)
        created += 1

    db.session.commit()
    logger.info(f'Тестовые проверяющие: удалено старых {deleted}, создано новых {created}')

    return jsonify({
        'success': True,
        'message': f'Готово: удалено старых {deleted}, создано новых {created} '
                   f'тестовых аккаунтов проверяющих. Пароль у всех: 12345678',
    }), 200


# Фиксированный тестовый набор — ровно две организации, по УНП, вместо
# всех организаций с флагом is_coordinator/is_approver в базе (их может
# быть сотни, тестовые аккаунты нужны не на все, а на конкретные две для
# прогона сценария согласования/утверждения).
TEST_APPROVAL_ORGS = [
    ('200100489', 'coordinator', 'Согласовывающая организация'),
    ('500022116', 'approver', 'Утверждающая организация'),
]


@db_bp.route('/create-test-approvers', methods=['POST'])
@csrf.exempt
def create_test_approvers_route():
    """Кнопка в админке «Создать тестовых согласующих/утверждающих»:
    пересоздаёт ровно два тестовых аккаунта — по одному на согласовывающую и
    утверждающую организацию из TEST_APPROVAL_ORGS (по УНП). Пароль у всех —
    12345678."""
    from flask_login import current_user
    from website import db
    from website.models import User, Organization

    if not current_user.is_authenticated or not getattr(current_user, 'is_admin', False):
        return jsonify({'success': False, 'message': 'Требуются права администратора'}), 403

    app_id = get_current_application_id()
    password_hash = generate_password_hash('12345678')

    deleted = User.query.filter(
        User.application_id == app_id,
        db.or_(
            User.email.like('test.coordinator.%@test.local'),
            User.email.like('test.approver.%@test.local'),
            User.email.like('test.coord-appr.%@test.local'),
        ),
    ).delete(synchronize_session=False)

    created = 0
    missing = []
    used_slugs = set()
    for ynp, prefix, label in TEST_APPROVAL_ORGS:
        org = Organization.query.filter_by(ynp=ynp).first()
        if not org:
            missing.append(ynp)
            continue
        _make_test_account(db, org, prefix, label, used_slugs, app_id, password_hash)
        created += 1

    db.session.commit()
    logger.info(f'Тестовые согласующие/утверждающие: удалено старых {deleted}, создано новых {created}')

    message = f'Готово: удалено старых {deleted}, создано новых {created} тестовых аккаунтов. Пароль у всех: 12345678'
    if missing:
        message += f'. Не найдены организации с УНП: {", ".join(missing)}'

    return jsonify({'success': created > 0, 'message': message}), (200 if created else 400)


@db_bp.route('/test-route', methods=['GET', 'POST'])
@csrf.exempt
def test_route():
    logger.info(f'test route')
    return jsonify({
        'success': True,
        'message': 'Succes test'
    }), 200
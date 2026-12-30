# enPlans

![Python](https://img.shields.io/badge/python-3.12-blue)
![Framework](https://img.shields.io/badge/framework-Flask-blue)
![Database](https://img.shields.io/badge/db-PostgreSQL-blue)

Automated system for organizations' energy-saving action plans: drafting a
plan, measures and indicators, statistics, approval and signing,
notifications, support chat, admin panel.

[enplans.energoeffect.gov.by](https://enplans.energoeffect.gov.by/)

## Requirements

- Python 3.12
- PostgreSQL 17+
- LibreOffice on a Linux server (`soffice` in `PATH`) for exporting plans to PDF
  and previewing `.doc`/`.docx` attachments; on Windows, installed Excel and Word are used.
  Install the fonts used in the documents (Times New Roman, Calibri), otherwise line breaks differ from Word
- [common-models](../common-models) and [eres-admin](../eres-admin) next to the app:

```
eres/
├─ common-models/
├─ eres-admin/
├─ erespondentN/
└─ enPlans/
```

## Install

```bash
python -m venv .venv
.venv\Scripts\activate          # Linux: source .venv/bin/activate
pip install -r requirements.txt # also installs ../eres-admin
pip install -e ../common-models
```

Settings are read from `website/.env`: the PostgreSQL connection
(`postrgeuser`, `postrgepass`, `postrgedbname`), `SECRET_KEY`, `PORT`, mail and
other service keys.

## Database

PostgreSQL database shared with erespondentN. App tables are in the `enplans`
schema (models in `website/models.py`, migrations in `migrations/`); shared
tables are in the `core` schema (common-models).

```bash
flask --app main upgrade-all              # create / update: core, then enplans
flask --app main db migrate -m "..."      # after changing website/models.py
flask --app main db current               # current revision of enplans
```

More on schemas and migrations in the common-models README.

## Run

```bash
python main.py
```

## Layout

| Path | Contents |
|---|---|
| `website/models.py` | app models (`enplans` schema) |
| `website/routes/` | pages and API |
| `website/utils/` | calculations and helpers |
| `website/admin.py` | admin panel sections (eres-admin) |
| `website/templates/`, `website/static/` | templates, JS, CSS, images |
| `migrations/` | migration history of the `enplans` schema |

## License

Proprietary software, see [LICENSE](LICENSE).

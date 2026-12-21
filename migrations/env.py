"""Миграции схемы enplans (таблицы enPlans). Схема core — flask core-db."""
from common_models.migrating import run_env

run_env('enplans')

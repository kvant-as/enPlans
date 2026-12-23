"""stat_plans.months: за сколько месяцев с начала года отчёт статистики

Revision ID: enplans_0004
Revises: enplans_0003
Create Date: 2026-12-23 16:00:00

"""
from alembic import op
import sqlalchemy as sa


revision = 'enplans_0004'
down_revision = 'enplans_0003'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('stat_plans', sa.Column('months', sa.Integer(), nullable=True), schema='enplans')


def downgrade():
    op.drop_column('stat_plans', 'months', schema='enplans')

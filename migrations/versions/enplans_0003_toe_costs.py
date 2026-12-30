"""toe_costs: стоимость 1 т у.т. по годам

Revision ID: enplans_0003
Revises: enplans_0002
Create Date: 2026-12-23 12:00:00

"""
from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = 'enplans_0003'
down_revision = 'enplans_0002'
branch_labels = None
depends_on = None


def upgrade():
    toe_costs = op.create_table('toe_costs',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('year', sa.Integer(), nullable=False),
    sa.Column('cost_usd', sa.Numeric(precision=10, scale=2), nullable=False),
    sa.CheckConstraint('cost_usd > 0', name='ck_toe_costs_cost_usd_positive'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('year', name='uq_toe_costs_year'),
    schema='enplans'
    )
    # Значения, которые раньше были записаны в коде создания плана.
    op.bulk_insert(toe_costs, [
        {'year': 2026, 'cost_usd': 260},
        {'year': 2027, 'cost_usd': 270},
    ])


def downgrade():
    op.drop_table('toe_costs', schema='enplans')

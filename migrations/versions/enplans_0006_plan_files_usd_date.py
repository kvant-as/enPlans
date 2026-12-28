"""plan_files, дата курса доллара и строка «атомная энергия»

Revision ID: enplans_0006
Revises: enplans_0005
Create Date: 2026-12-24 16:00:00

"""
from alembic import op
import sqlalchemy as sa


revision = 'enplans_0006'
down_revision = 'enplans_0005'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table('plan_files',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('plan_id', sa.Integer(), nullable=False),
    sa.Column('filename', sa.String(length=255), nullable=False),
    sa.Column('original_name', sa.String(length=400), nullable=True),
    sa.Column('uploaded_at', sa.DateTime(), nullable=True),
    sa.ForeignKeyConstraint(['plan_id'], ['enplans.plans.id'], ),
    sa.PrimaryKeyConstraint('id'),
    schema='enplans'
    )
    op.create_index('ix_plan_files_plan_id', 'plan_files', ['plan_id'], schema='enplans')
    # У планов, созданных раньше, дата курса неизвестна — остаётся пустой.
    op.add_column('plans', sa.Column('usd_rate_date', sa.Date(), nullable=True), schema='enplans')
    # Строка 143 формы 12-тэк: только у атомной станции, поэтому необязательная.
    # На пустой базе справочник заполнит fill_indicators (routes/db_bp.py).
    op.execute("""
        INSERT INTO enplans.indicators
            (id_unit, code, name, "CoeffToTut", is_local, is_renewable, "IsMandatory", "Group", "RowN",
             is_computed, higher_is_better, is_custom)
        SELECT id_unit, '1435', 'атомная энергия', "CoeffToTut", false, false, false, 2, 8, false, NULL, false
        FROM enplans.indicators
        WHERE code = '1405' AND NOT EXISTS (SELECT 1 FROM enplans.indicators WHERE code = '1435')
        ORDER BY id LIMIT 1
    """)


def downgrade():
    op.execute("""
        DELETE FROM enplans.indicators_usage
        WHERE id_indicator IN (SELECT id FROM enplans.indicators WHERE code = '1435')
    """)
    op.execute("DELETE FROM enplans.indicators WHERE code = '1435'")
    op.drop_column('plans', 'usd_rate_date', schema='enplans')
    op.drop_index('ix_plan_files_plan_id', table_name='plan_files', schema='enplans')
    op.drop_table('plan_files', schema='enplans')

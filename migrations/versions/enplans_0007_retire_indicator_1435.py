"""Исключение показателя 1435 из справочника без удаления данных планов."""

from alembic import op


revision = 'enplans_0007'
down_revision = 'enplans_0006'
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        DELETE FROM enplans.indicators
        WHERE code = '1435'
          AND NOT EXISTS (
              SELECT 1 FROM enplans.indicators_usage u
              WHERE u.id_indicator = indicators.id
          )
    """)


def downgrade():
    op.execute("""
        INSERT INTO enplans.indicators
            (id_unit, code, name, "CoeffToTut", is_local, is_renewable, "IsMandatory", "Group", "RowN",
             is_computed, higher_is_better, is_custom)
        SELECT id_unit, '1435', 'атомная энергия', "CoeffToTut", false, false, false, 2, 8, false, NULL, false
        FROM enplans.indicators
        WHERE code = '1405' AND NOT EXISTS (SELECT 1 FROM enplans.indicators WHERE code = '1435')
        ORDER BY id LIMIT 1
    """)

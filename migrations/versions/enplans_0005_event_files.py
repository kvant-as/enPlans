"""event_files: несколько файлов ТЭО у мероприятия

Revision ID: enplans_0005
Revises: enplans_0004
Create Date: 2026-12-23 18:00:00

"""
from alembic import op
import sqlalchemy as sa


revision = 'enplans_0005'
down_revision = 'enplans_0004'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table('event_files',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('event_id', sa.Integer(), nullable=False),
    sa.Column('filename', sa.String(length=255), nullable=False),
    sa.Column('original_name', sa.String(length=400), nullable=True),
    sa.Column('uploaded_at', sa.DateTime(), nullable=True),
    sa.ForeignKeyConstraint(['event_id'], ['enplans.events.id'], ),
    sa.PrimaryKeyConstraint('id'),
    schema='enplans'
    )
    op.create_index('ix_event_files_event_id', 'event_files', ['event_id'], schema='enplans')
    # Уже прикреплённые файлы переносятся в новую таблицу.
    op.execute("""
        INSERT INTO enplans.event_files (event_id, filename, original_name, uploaded_at)
        SELECT id, teo_filename, teo_original_name, teo_uploaded_at
        FROM enplans.events WHERE teo_filename IS NOT NULL ORDER BY id
    """)
    op.drop_column('events', 'teo_filename', schema='enplans')
    op.drop_column('events', 'teo_original_name', schema='enplans')
    op.drop_column('events', 'teo_uploaded_at', schema='enplans')


def downgrade():
    op.add_column('events', sa.Column('teo_filename', sa.String(length=255), nullable=True), schema='enplans')
    op.add_column('events', sa.Column('teo_original_name', sa.String(length=400), nullable=True), schema='enplans')
    op.add_column('events', sa.Column('teo_uploaded_at', sa.DateTime(), nullable=True), schema='enplans')
    # Место под файл снова одно: остаётся первый прикреплённый.
    op.execute("""
        UPDATE enplans.events e
        SET teo_filename = f.filename, teo_original_name = f.original_name, teo_uploaded_at = f.uploaded_at
        FROM (SELECT DISTINCT ON (event_id) * FROM enplans.event_files ORDER BY event_id, id) f
        WHERE f.event_id = e.id
    """)
    op.drop_index('ix_event_files_event_id', table_name='event_files', schema='enplans')
    op.drop_table('event_files', schema='enplans')

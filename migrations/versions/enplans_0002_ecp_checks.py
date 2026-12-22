"""ecp_checks: пройденные проверки сертификата ЭЦП

Revision ID: enplans_0002
Revises: enplans_0001
Create Date: 2026-12-21 10:30:00

"""
from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = 'enplans_0002'
down_revision = 'enplans_0001'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table('ecp_checks',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('user_id', sa.Integer(), nullable=True),
    sa.Column('plan_id', sa.Integer(), nullable=True),
    sa.Column('approval_path_id', sa.Integer(), nullable=True),
    sa.Column('organization_id', sa.Integer(), nullable=True),
    sa.Column('person', sa.String(length=500), nullable=False),
    sa.Column('serial_number', sa.String(length=64), nullable=False),
    sa.Column('fingerprint', sa.String(length=64), nullable=False),
    sa.Column('owner_name', sa.String(length=500), nullable=False),
    sa.Column('owner_unp', sa.String(length=9), nullable=True),
    sa.Column('issuer', sa.String(length=1000), nullable=False),
    sa.Column('valid_from', sa.DateTime(), nullable=False),
    sa.Column('valid_to', sa.DateTime(), nullable=False),
    sa.Column('name_matched', sa.Boolean(), nullable=False),
    sa.Column('unp_matched', sa.Boolean(), nullable=False),
    sa.Column('created_at', sa.DateTime(), nullable=False),
    sa.Column('used_at', sa.DateTime(), nullable=True),
    sa.Column('action', sa.String(length=20), nullable=True),
    sa.ForeignKeyConstraint(['user_id'], ['core.user.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['plan_id'], ['enplans.plans.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['approval_path_id'], ['enplans.plan_approval_paths.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['organization_id'], ['core.organization.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id'),
    schema='enplans'
    )
    op.create_index('ix_ecp_checks_user_id', 'ecp_checks', ['user_id'], unique=False, schema='enplans')
    op.create_index('ix_ecp_checks_plan_id', 'ecp_checks', ['plan_id'], unique=False, schema='enplans')


def downgrade():
    op.drop_index('ix_ecp_checks_plan_id', table_name='ecp_checks', schema='enplans')
    op.drop_index('ix_ecp_checks_user_id', table_name='ecp_checks', schema='enplans')
    op.drop_table('ecp_checks', schema='enplans')

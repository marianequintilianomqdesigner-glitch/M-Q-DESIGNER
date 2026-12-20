import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBackfillProfileFromAuthUser,
  isCrmClientProfile,
  isSelectableClientProfile,
  normalizeAccountStatus,
} from './clientProfiles.ts';

test('isCrmClientProfile and isSelectableClientProfile include valid clients even with null/empty account_status or null is_active', () => {
  const standardClient = {
    id: 'u-1',
    role: 'client',
    is_active: true,
    account_status: 'active',
  };
  const emptyStatusClient = {
    id: 'u-2',
    role: ' Client ',
    is_active: null,
    account_status: '',
  };
  const missingRoleClient = {
    id: 'u-3',
    role: null,
    is_active: true,
    account_status: null,
  };
  const blockedClient = {
    id: 'u-4',
    role: 'client',
    is_active: true,
    account_status: 'blocked_temporary',
  };
  const adminUser = {
    id: 'u-5',
    role: 'admin',
    is_active: true,
    account_status: 'active',
  };
  const ownerUser = {
    id: 'u-6',
    role: 'owner',
    is_active: true,
    account_status: 'active',
  };

  const bannedClient = {
    id: 'u-7',
    role: 'client',
    is_active: true,
    account_status: 'banned',
  };

  const genericBlockedClient = {
    id: 'u-8',
    role: 'client',
    is_active: true,
    account_status: 'blocked',
  };

  assert.equal(normalizeAccountStatus(''), 'active');
  assert.equal(normalizeAccountStatus(null), 'active');
  assert.equal(normalizeAccountStatus('blocked'), 'blocked');
  assert.equal(normalizeAccountStatus('blocked_indefinite'), 'blocked_indefinite');
  assert.equal(normalizeAccountStatus('banned'), 'banned');

  assert.equal(isCrmClientProfile(standardClient), true);
  assert.equal(isCrmClientProfile(emptyStatusClient), true);
  assert.equal(isCrmClientProfile(missingRoleClient), true);
  assert.equal(isCrmClientProfile(blockedClient), true);
  assert.equal(isCrmClientProfile(genericBlockedClient), true);
  assert.equal(isCrmClientProfile(bannedClient), true);
  assert.equal(isCrmClientProfile(adminUser), false);
  assert.equal(isCrmClientProfile(ownerUser), false);

  assert.equal(isSelectableClientProfile(standardClient), true);
  assert.equal(isSelectableClientProfile(emptyStatusClient), true);
  assert.equal(isSelectableClientProfile(missingRoleClient), true);
  assert.equal(isSelectableClientProfile(blockedClient), false);
  assert.equal(isSelectableClientProfile(genericBlockedClient), false);
  assert.equal(isSelectableClientProfile(bannedClient), false);
  assert.equal(isSelectableClientProfile(adminUser), false);
});

test('buildBackfillProfileFromAuthUser recovers orphan client accounts and skips staff/banned/deleted users', () => {
  const orphanClient = buildBackfillProfileFromAuthUser({
    id: '11111111-2222-3333-4444-555555555555',
    email: 'Maria.Silva@Example.com',
    user_metadata: {
      full_name: 'Maria Silva',
      cpf: '12345678909',
      phone: '69991234567',
    },
    app_metadata: { role: 'client' },
  });

  assert.ok(orphanClient);
  assert.equal(orphanClient.full_name, 'Maria Silva');
  assert.equal(orphanClient.email, 'maria.silva@example.com');
  assert.equal(orphanClient.cpf, '123.456.789-09');
  assert.equal(orphanClient.phone, '(69) 99123-4567');
  assert.equal(orphanClient.role, 'client');
  assert.equal(orphanClient.is_active, true);

  const staffUser = buildBackfillProfileFromAuthUser({
    id: '22222222-2222-3333-4444-555555555555',
    email: 'owner@studio.com',
    app_metadata: { role: 'owner' },
  });
  assert.equal(staffUser, null);

  const bannedUser = buildBackfillProfileFromAuthUser(
    {
      id: '33333333-2222-3333-4444-555555555555',
      email: 'banned@example.com',
      banned_until: '2099-01-01T00:00:00.000Z',
    },
    Date.parse('2026-12-17T12:00:00.000Z'),
  );
  assert.equal(bannedUser, null);
});

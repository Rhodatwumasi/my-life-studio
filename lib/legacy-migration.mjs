export const LEGACY_STORAGE_KEY = 'ritm-data';

const MIGRATION_KEY_PREFIX = 'ritm-supabase-migration-v1';
const COLLECTIONS = [
  'tasks',
  'events',
  'goals',
  'prayers',
  'bible',
  'journal',
  'posts',
  'transactions',
  'meals',
  'habits',
  'shopping',
  'wishlist',
  'books',
  'notes',
];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function countRecords(data) {
  return COLLECTIONS.reduce((total, collection) => {
    const records = data[collection];
    if (records === undefined) return total;
    if (!Array.isArray(records)) {
      throw new Error(`Saved planner field "${collection}" is not a list.`);
    }
    return total + records.length;
  }, 0);
}

function getMigrationId(storage, userId, suppliedId) {
  const key = `${MIGRATION_KEY_PREFIX}:${userId}`;
  if (suppliedId !== undefined) {
    if (!UUID_PATTERN.test(suppliedId)) throw new Error('Migration ID must be a UUID.');
    return suppliedId;
  }

  const savedId = storage.getItem(key);
  if (savedId !== null) {
    if (!UUID_PATTERN.test(savedId)) {
      throw new Error('The saved migration retry ID is invalid; local planner data was not changed.');
    }
    return savedId;
  }

  const migrationId = globalThis.crypto?.randomUUID?.();
  if (!migrationId) throw new Error('Secure UUID generation is unavailable in this browser.');
  storage.setItem(key, migrationId);
  return migrationId;
}

export function prepareLegacyMigration({
  storage = globalThis.localStorage,
  userId,
  migrationId,
} = {}) {
  if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') {
    throw new Error('Browser storage is unavailable; saved planner data was not changed.');
  }
  if (typeof userId !== 'string' || !UUID_PATTERN.test(userId)) {
    throw new Error('A signed-in account ID is required before preparing migration.');
  }

  const serialized = storage.getItem(LEGACY_STORAGE_KEY);
  if (serialized === null) return null;

  let sourceData;
  try {
    sourceData = JSON.parse(serialized);
  } catch {
    throw new Error('Saved planner data is not valid JSON; it was left unchanged.');
  }
  if (!isRecord(sourceData)) {
    throw new Error('Saved planner data is not an object; it was left unchanged.');
  }

  const supportedFields = ['name', 'avatar', 'settings', ...COLLECTIONS];
  if (!supportedFields.some((field) => sourceData[field] !== undefined)) {
    throw new Error('Saved data does not contain a My Life Studio planner; it was left unchanged.');
  }
  if (sourceData.settings !== undefined && !isRecord(sourceData.settings)) {
    throw new Error('Saved planner settings are invalid; they were left unchanged.');
  }

  const recordCount = countRecords(sourceData);
  const image = sourceData.settings?.vision ?? null;
  if (image !== null && typeof image !== 'string') {
    throw new Error('Saved vision-board image data is invalid; it was left unchanged.');
  }

  return {
    migrationId: getMigrationId(storage, userId, migrationId),
    sourceData,
    visionImageDataUrl: image,
    recordCount,
  };
}

export async function migrateLegacyData({
  storage = globalThis.localStorage,
  userId,
  migrationId,
  importData,
} = {}) {
  if (typeof importData !== 'function') {
    throw new Error('A cloud import handler is required; saved planner data was not changed.');
  }

  const sourceBeforeMigration = storage?.getItem?.(LEGACY_STORAGE_KEY) ?? null;
  const plan = prepareLegacyMigration({ storage, userId, migrationId });
  if (plan === null) return { status: 'no-local-data', localDataRetained: true };

  const result = await importData(plan);
  if (
    !isRecord(result)
    || result.migrationId !== plan.migrationId
    || result.recordCount !== plan.recordCount
  ) {
    throw new Error('Cloud import could not be verified; the local planner data was left unchanged.');
  }

  if (storage.getItem(LEGACY_STORAGE_KEY) !== sourceBeforeMigration) {
    throw new Error('The local planner changed during migration; both copies were kept for review.');
  }

  return {
    status: 'imported',
    migrationId: plan.migrationId,
    recordCount: plan.recordCount,
    localDataRetained: true,
  };
}

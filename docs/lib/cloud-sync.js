(function attachCloudSync(root, factory) {
  const library = factory();
  if (typeof module === 'object' && module.exports) module.exports = library;
  else root.MyLifeCloudSync = library;
}(globalThis, function createCloudSyncLibrary() {
  const COLLECTIONS = Object.freeze([
    'tasks', 'events', 'goals', 'prayers', 'bible', 'journal', 'posts',
    'transactions', 'meals', 'habits', 'shopping', 'wishlist', 'books', 'notes',
  ]);

  function recordKey(collection, index, item) {
    if (item && typeof item === 'object' && typeof item._cloudKey === 'string') return item._cloudKey;
    return `${collection}:${index}`;
  }

  function cloudRecordKey(collection, row) {
    return typeof row.payload === 'object' && row.payload !== null
      && typeof row.payload._cloudKey === 'string'
      ? row.payload._cloudKey
      : `${collection}:${row.position}`;
  }

  function mergePlannerData(localData, cloudRows) {
    const merged = JSON.parse(JSON.stringify(localData));
    const conflicts = [];
    const cloudByCollection = Object.fromEntries(COLLECTIONS.map((collection) => [collection, []]));
    const deletedKeys = Object.fromEntries(COLLECTIONS.map((collection) => [collection, new Set()]));
    const preferLocal = new Set((merged.settings?.cloudPreferLocal || [])
      .filter((entry) => entry && typeof entry.collection === 'string' && typeof entry.key === 'string')
      .map((entry) => `${entry.collection}\u0000${entry.key}`));
    for (const entry of merged.settings?.cloudDeletedKeys || []) {
      if (entry && COLLECTIONS.includes(entry.collection) && typeof entry.key === 'string') {
        deletedKeys[entry.collection].add(entry.key);
      }
    }

    for (const row of cloudRows || []) {
      if (!COLLECTIONS.includes(row.collection) || row.payload === undefined) continue;
      const key = cloudRecordKey(row.collection, row);
      if (row.is_deleted) {
        deletedKeys[row.collection].add(key);
        continue;
      }
      if (deletedKeys[row.collection].has(key)) continue;
      cloudByCollection[row.collection].push(row);
    }

    for (const collection of COLLECTIONS) {
      const sourceItems = Array.isArray(merged[collection]) ? merged[collection] : [];
      const localItems = sourceItems.map((item, index) => (
        item && typeof item === 'object' && !Array.isArray(item) && typeof item._cloudKey !== 'string'
          ? { ...item, _cloudKey: `${collection}:${index}` }
          : item
      )).filter((item, index) => !deletedKeys[collection].has(recordKey(collection, index, item)));
      const cloudItems = cloudByCollection[collection].sort((a, b) => (a.position || 0) - (b.position || 0));

      const result = [...localItems];
      for (const row of cloudItems) {
        const key = cloudRecordKey(collection, row);
        const payload = row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload)
          ? { ...row.payload, _cloudKey: key }
          : row.payload;
        const localIndex = result.findIndex((item, index) => recordKey(collection, index, item) === key);
        if (localIndex === -1) {
          result.push(payload);
          continue;
        }
        const localItem = result[localIndex];
        const serialLocal = JSON.stringify(localItem);
        const serialCloud = JSON.stringify(payload);
        if (serialLocal !== serialCloud && !preferLocal.has(`${collection}\u0000${key}`)) {
          conflicts.push({
            collection,
            key,
            local: localItem,
            cloud: payload,
            detectedAt: new Date().toISOString(),
          });
        }
      }
      merged[collection] = result;
    }

    merged.settings = merged.settings || {};
    merged.settings.syncConflicts = conflicts.length
      ? [...new Map([...(merged.settings.syncConflicts || []), ...conflicts]
        .map((conflict) => [`${conflict.collection}\u0000${conflict.key}`, conflict])).values()].slice(-100)
      : (merged.settings.syncConflicts || []);
    merged.settings.cloudDeletedKeys = Array.isArray(merged.settings.cloudDeletedKeys)
      ? merged.settings.cloudDeletedKeys
      : [];
    return { data: merged, conflicts };
  }

  function rowsForData(userId, data, cloudRows = []) {
    const rows = [];
    const existingKeys = new Map();
    for (const row of cloudRows) {
      if (COLLECTIONS.includes(row.collection) && !row.is_deleted && row.legacy_key) {
        existingKeys.set(`${row.collection}\u0000${cloudRecordKey(row.collection, row)}`, row.legacy_key);
      }
    }
    for (const collection of COLLECTIONS) {
      const items = Array.isArray(data[collection]) ? data[collection] : [];
      items.forEach((item, position) => {
        const key = recordKey(collection, position, item);
        rows.push({
          user_id: userId,
          collection,
          position,
          payload: typeof item === 'object' && item !== null ? { ...item, _cloudKey: key } : item,
          legacy_key: existingKeys.get(`${collection}\u0000${key}`) || `sync:${collection}:${key}`,
          is_deleted: false,
        });
      });
    }
    return rows;
  }

  async function runSync({ client, userId, localData, online, onStatus = () => {} }) {
    if (online === false || (online === undefined && !navigatorOnLine())) {
      onStatus({ state: 'offline', pending: true });
      return { state: 'offline', data: localData, conflicts: [] };
    }
    onStatus({ state: 'syncing', pending: true });
    const { data: cloudRows, error: readError } = await client
      .from('planner_records')
      .select('collection,payload,position,legacy_key,updated_at,is_deleted')
      .eq('user_id', userId)
      .order('collection')
      .order('position');
    if (readError) throw readError;

    const merged = mergePlannerData(localData, cloudRows || []);
    if (merged.conflicts.length) {
      onStatus({ state: 'conflicts', pending: true, conflictCount: merged.conflicts.length });
      return { state: 'conflicts', data: merged.data, conflicts: merged.conflicts };
    }

    const rows = rowsForData(userId, merged.data, cloudRows || []);
    const tombstones = [];
    for (const entry of merged.data.settings.cloudDeletedKeys) {
      if (!entry || !COLLECTIONS.includes(entry.collection) || typeof entry.key !== 'string') continue;
      const existing = (cloudRows || []).find((row) => (
        row.collection === entry.collection && cloudRecordKey(entry.collection, row) === entry.key
      ));
      if (existing && !existing.is_deleted) {
        tombstones.push({
          user_id: userId,
          collection: entry.collection,
          position: existing.position,
          payload: { _cloudKey: entry.key },
          legacy_key: existing.legacy_key || `sync:${entry.collection}:${entry.key}`,
          is_deleted: true,
        });
      }
    }
    if (rows.length || tombstones.length) {
      const { error: writeError } = await client
        .from('planner_records')
        .upsert([...rows, ...tombstones], { onConflict: 'user_id,legacy_key' });
      if (writeError) throw writeError;
    }
    merged.data.settings.cloudDeletedKeys = [];
    merged.data.settings.cloudPreferLocal = [];
    onStatus({ state: 'synced', pending: false });
    return { state: 'synced', data: merged.data, conflicts: [] };
  }

  async function migrateLegacyData({ client, userId, sourceData, migrationId, storage, visionPath = null }) {
    const { data, error } = await client.rpc('import_legacy_planner_data', {
      p_migration_id: migrationId,
      p_legacy_data: sourceData,
      p_vision_path: visionPath,
    });
    if (error) throw error;
    if (!data || data.migration_id !== migrationId) {
      throw new Error('The migration response could not be verified.');
    }
    return data;
  }

  async function uploadPrivateVisionBoard({ client, userId, file }) {
    if (!(file instanceof Blob)) throw new Error('Choose a valid image file.');
    if (file.size > 2 * 1024 * 1024) throw new Error('Image files must be 2 MB or smaller.');
    const type = file.type;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(type)) {
      throw new Error('Choose a JPEG, PNG or WebP image.');
    }
    const extension = type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg';
    const path = `${userId}/vision-${Date.now()}.${extension}`;
    const { error } = await client.storage.from('vision-boards').upload(path, file, {
      contentType: type,
      cacheControl: '3600',
      upsert: false,
    });
    if (error) throw error;
    return path;
  }

  function navigatorOnLine() {
    return typeof navigator === 'undefined' || navigator.onLine !== false;
  }

  return {
    COLLECTIONS,
    recordKey,
    mergePlannerData,
    rowsForData,
    runSync,
    migrateLegacyData,
    uploadPrivateVisionBoard,
  };
}));

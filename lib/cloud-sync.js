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

  function mergePlannerData(localData, cloudRows) {
    const merged = JSON.parse(JSON.stringify(localData));
    const conflicts = [];
    const cloudByCollection = Object.fromEntries(COLLECTIONS.map((collection) => [collection, []]));

    for (const row of cloudRows || []) {
      if (!COLLECTIONS.includes(row.collection) || row.payload === undefined) continue;
      cloudByCollection[row.collection].push(row);
    }

    for (const collection of COLLECTIONS) {
      const localItems = Array.isArray(merged[collection]) ? merged[collection] : [];
      const localByKey = new Map(localItems.map((item, index) => [recordKey(collection, index, item), item]));
      const cloudItems = cloudByCollection[collection].sort((a, b) => (a.position || 0) - (b.position || 0));

      const result = [...localItems];
      for (const row of cloudItems) {
        let key = typeof row.payload === 'object' && row.payload !== null
          ? row.payload._cloudKey
          : null;
        if (typeof key !== 'string') key = row.legacy_key?.split(':').slice(1, -1).join(':') || `${collection}:${row.position}`;
        const localIndex = result.findIndex((item, index) => recordKey(collection, index, item) === key);
        if (localIndex === -1) {
          result.push(row.payload);
          continue;
        }
        const localItem = result[localIndex];
        const serialLocal = JSON.stringify(localItem);
        const serialCloud = JSON.stringify(row.payload);
        if (serialLocal !== serialCloud) {
          conflicts.push({
            collection,
            key,
            local: localItem,
            cloud: row.payload,
            detectedAt: new Date().toISOString(),
          });
        }
      }
      merged[collection] = result;
    }

    merged.settings = merged.settings || {};
    merged.settings.syncConflicts = conflicts.length
      ? [...(merged.settings.syncConflicts || []), ...conflicts].slice(-100)
      : (merged.settings.syncConflicts || []);
    return { data: merged, conflicts };
  }

  function rowsForData(userId, data) {
    const rows = [];
    for (const collection of COLLECTIONS) {
      const items = Array.isArray(data[collection]) ? data[collection] : [];
      items.forEach((item, position) => {
        const key = recordKey(collection, position, item);
        rows.push({
          user_id: userId,
          collection,
          position,
          payload: typeof item === 'object' && item !== null ? { ...item, _cloudKey: key } : item,
          legacy_key: `sync:${collection}:${key}`,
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
      .select('collection,payload,position,legacy_key,updated_at')
      .eq('user_id', userId)
      .order('collection')
      .order('position');
    if (readError) throw readError;

    const merged = mergePlannerData(localData, cloudRows || []);
    if (merged.conflicts.length) {
      onStatus({ state: 'conflicts', pending: true, conflictCount: merged.conflicts.length });
      return { state: 'conflicts', data: merged.data, conflicts: merged.conflicts };
    }

    const rows = rowsForData(userId, merged.data);
    if (rows.length) {
      const { error: writeError } = await client
        .from('planner_records')
        .upsert(rows, { onConflict: 'user_id,legacy_key' });
      if (writeError) throw writeError;
    }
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

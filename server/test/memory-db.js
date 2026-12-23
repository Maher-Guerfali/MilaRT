// Runs the real Mongoose models on a tiny in-memory store, so tests need no
// MongoDB. Supports only the operators this app uses, and throws on others.
import mongoose from 'mongoose';
import { Room, Board } from '../src/models.js';

const get = (doc, path) => path.split('.').reduce((o, k) => o?.[k], doc);
const same = (a, b) => String(a) === String(b);

function matches(doc, filter = {}) {
  return Object.entries(filter).every(([path, want]) => {
    const have = get(doc, path);
    if (want && want.constructor === Object) {
      return Object.entries(want).every(([op, v]) => {
        if (op === '$in') return v.some((x) => same(x, have));
        if (op === '$exists') return (have !== undefined) === v;
        throw new Error(`memory-db: ${op}`);
      });
    }
    return same(want, have);
  });
}

function project(doc, projection) {
  if (!doc) return null;
  const out = structuredCloneDoc(doc);
  const entries = Object.entries(projection || {});
  if (!entries.length) return out;
  if (entries.some(([, v]) => v)) {
    return Object.fromEntries(Object.entries(out).filter(([k]) => k === '_id' || projection[k]));
  }
  for (const [k] of entries) delete out[k];
  return out;
}

const structuredCloneDoc = (d) => mongoose.mongo.BSON.deserialize(mongoose.mongo.BSON.serialize(d));

function apply(doc, update) {
  for (const [op, fields] of Object.entries(update)) {
    for (const [k, v] of Object.entries(fields)) {
      if (op === '$set') doc[k] = v;
      else if (op === '$unset') delete doc[k];
      else if (op === '$push') doc[k].push(...(v.$each || [v]));
      else if (op === '$pull') doc[k] = doc[k].filter((x) => !matches(x, v));
      else if (op === '$setOnInsert' || op === '$inc') { if (op === '$inc') doc[k] = (doc[k] || 0) + v; }
      else throw new Error(`memory-db: ${op}`);
    }
  }
}

export function useMemoryDb() {
  mongoose.set('autoIndex', false);
  mongoose.set('autoCreate', false);
  mongoose.set('bufferCommands', false);
  const stores = {};
  for (const Model of [Room, Board]) {
    const docs = (stores[Model.modelName] = []);
    const find = (f) => docs.find((d) => matches(d, f));
    Object.assign(Model.collection, {
      insertOne: async (d) => { docs.push(structuredCloneDoc(d)); return { acknowledged: true, insertedId: d._id }; },
      findOne: async (f, o = {}) => project(find(f), o.projection),
      find: (f, o = {}) => ({ toArray: async () => docs.filter((d) => matches(d, f)).map((d) => project(d, o.projection)) }),
      updateOne: async (f, u) => { const d = find(f); if (d) apply(d, u); return { acknowledged: true, matchedCount: d ? 1 : 0, modifiedCount: d ? 1 : 0 }; },
      findOneAndUpdate: async (f, u, o = {}) => { const d = find(f); if (d) apply(d, u); return project(d, o.projection); },
      deleteOne: async (f) => { const i = docs.findIndex((d) => matches(d, f)); if (i >= 0) docs.splice(i, 1); return { deletedCount: i >= 0 ? 1 : 0 }; },
      deleteMany: async (f) => { let n = 0; for (let i = docs.length; i--;) if (matches(docs[i], f)) { docs.splice(i, 1); n++; } return { deletedCount: n }; },
    });
  }
  return stores;
}

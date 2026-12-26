// حفظ جلسة Baileys في MongoDB بدل الملفات المحلية، حتى تبقى الجلسة
// بعد سبات/إعادة تشغيل Render المجاني (قرصه مؤقت).
// يُفعَّل عند وجود MONGODB_URI. الجلسة تُشفَّر AES-256-GCM إذا وُجد
// SESSION_ENCRYPTION_KEY (32 بايت بصيغة base64 أو hex) في متغيرات البيئة.
import { MongoClient } from "mongodb";
import { initAuthCreds, BufferJSON, makeCacheableSignalKeyStore } from "@whiskeysockets/baileys";
import crypto from "node:crypto";

const COLLECTION = "baileys_auth";
let clientPromise = null;
let writeQueue = Promise.resolve();
function enqueue(fn) {
  const run = async () => {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try { return await fn(); }
      catch (e) {
        console.error(`⚠️ عملية جلسة MongoDB فشلت (محاولة ${attempt}/3):`, e.message);
        if (attempt === 3) throw e;
        await new Promise((r) => setTimeout(r, attempt * 1000));
      }
    }
  };
  writeQueue = writeQueue.then(run, run);
  return writeQueue;
}
export function drainSessionQueue() { return writeQueue.catch(() => {}); }

function encryptionKey() {
  const raw = process.env.SESSION_ENCRYPTION_KEY || "";
  if (!raw) return null;
  let key = null;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) key = Buffer.from(raw, "hex");
  else {
    try { key = Buffer.from(raw, "base64"); } catch (_) { key = null; }
  }
  if (!key || key.length !== 32) {
    console.error("⚠️ SESSION_ENCRYPTION_KEY غير صالح (يلزم 32 بايت base64/hex) — تُحفظ الجلسة دون تشفير تطبيقي");
    return null;
  }
  return key;
}

function encode(value) {
  const json = JSON.stringify(value, BufferJSON.replacer);
  const key = encryptionKey();
  if (!key) return json;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(json, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return "enc:v1:" + Buffer.concat([iv, tag, data]).toString("base64");
}

function decode(stored) {
  if (typeof stored !== "string") return null;
  let json = stored;
  if (stored.startsWith("enc:v1:")) {
    const key = encryptionKey();
    if (!key) throw new Error("الجلسة مشفرة لكن SESSION_ENCRYPTION_KEY غير مضبوط");
    const buf = Buffer.from(stored.slice(7), "base64");
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const data = buf.subarray(28);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    json = Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  }
  return JSON.parse(json, BufferJSON.reviver);
}

async function collection() {
  if (!clientPromise) {
    clientPromise = (async () => {
      const client = new MongoClient(process.env.MONGODB_URI, {
        serverSelectionTimeoutMS: 15000,
        maxPoolSize: 5,
      });
      await client.connect();
      const dbName = process.env.MONGODB_DB || "whatsapp_school_bot";
      return client.db(dbName).collection(COLLECTION);
    })();
  }
  return clientPromise;
}

export async function useMongoAuthState() {
  const col = await collection();
  const read = (id) => enqueue(async () => {
    const doc = await col.findOne({ _id: id });
    if (!doc) return null;
    try { return decode(doc.value); }
    catch (e) {
      console.error(`⚠️ وثيقة جلسة تالفة ${id} — حذفها:`, e.message);
      await col.deleteOne({ _id: id }).catch(() => {});
      return null;
    }
  });
  const write = (id, value) => enqueue(async () => {
    if (value == null) {
      await col.deleteOne({ _id: id });
    } else {
      await col.updateOne({ _id: id }, { $set: { value: encode(value) } }, { upsert: true });
    }
  });

  const creds = (await read("creds")) || initAuthCreds();

  const keys = {
    get: (type, ids) => enqueue(async () => {
      const data = {};
      const docs = await col
        .find({ _id: { $in: ids.map((id) => `${type}-${id}`) } })
        .toArray();
      const byId = new Map(docs.map((d) => [d._id, d.value]));
      for (const id of ids) {
        let value = null;
        if (byId.has(`${type}-${id}`)) {
          try { value = decode(byId.get(`${type}-${id}`)); }
          catch (e) {
            console.error(`⚠️ مفتاح جلسة تالف ${type}-${id} — حذفه:`, e.message);
            await col.deleteOne({ _id: `${type}-${id}` }).catch(() => {});
          }
        }
        if (type === "app-state-sync-key" && value) {
          const { proto } = await import("@whiskeysockets/baileys");
          value = proto.Message.AppStateSyncKeyData.fromObject(value);
        }
        data[id] = value;
      }
      return data;
    }),
    set: (data) => enqueue(async () => {
      const ops = [];
      for (const type of Object.keys(data)) {
        for (const id of Object.keys(data[type])) {
          const value = data[type][id];
          const docId = `${type}-${id}`;
          if (value == null) ops.push({ deleteOne: { filter: { _id: docId } } });
          else ops.push({ updateOne: { filter: { _id: docId }, update: { $set: { value: encode(value) } }, upsert: true } });
        }
      }
      if (ops.length) await col.bulkWrite(ops, { ordered: false });
    }),
  };

  return {
    state: { creds, keys: makeCacheableSignalKeyStore(keys, undefined) },
    saveCreds: async () => write("creds", creds),
    hasSession: async () => !!(creds.registered && creds.me),
  };
}

export async function clearMongoAuthState() {
  const col = await collection();
  await enqueue(() => col.deleteMany({}));
}

// قفل نسخة واحدة: نسخة واحدة فقط تفتح اتصال واتساب على نفس الجلسة
const INSTANCE_ID = Math.random().toString(36).slice(2) + "-" + process.pid;
let leaseTimer = null;
async function leaseCollection() {
  const col = await collection();
  return col.db.collection("bot_lease");
}
export async function acquireLease() {
  const col = await leaseCollection();
  const now = Date.now();
  const res = await col.updateOne(
    { _id: "lease", $or: [{ expiresAt: { $lt: now } }, { instanceId: INSTANCE_ID }] },
    { $set: { instanceId: INSTANCE_ID, expiresAt: now + 30000 } }
  );
  if (res.matchedCount === 0) {
    try {
      await col.insertOne({ _id: "lease", instanceId: INSTANCE_ID, expiresAt: now + 30000 });
    } catch (_) { return false; }
  }
  if (!leaseTimer) {
    leaseTimer = setInterval(async () => {
      try {
        const c = await leaseCollection();
        await c.updateOne({ _id: "lease", instanceId: INSTANCE_ID }, { $set: { expiresAt: Date.now() + 30000 } });
      } catch (_) {}
    }, 10000);
    leaseTimer.unref?.();
  }
  return true;
}

/**
 * Durable library shelf — IndexedDB (browser) + optional Electron userData file.
 * localStorage alone tops out around 5MB and silently truncates large shelves.
 */

import type { FolioLibrary } from "./types";

const IDB_NAME = "folio-library-store";
const IDB_STORE = "kv";
const IDB_KEY = "library";
const LS_INDEX_KEY = "folio:library:index";
/** Marker so we know IDB is the authority after migration. */
const LS_BACKEND_KEY = "folio:library:backend";

export type LibraryBackend = "idb" | "desk-file" | "localStorage";

type DeskBridge = {
  isDesktop?: boolean;
  readLibraryFile?: () => Promise<string | null>;
  writeLibraryFile?: (json: string) => Promise<boolean>;
};

function desk(): DeskBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = (window as Window & { folioDesk?: DeskBridge }).folioDesk;
  return bridge?.isDesktop ? bridge : null;
}

function openIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () =>
      reject(req.error ?? new Error("IndexedDB open failed"));
  });
}

async function idbGet(): Promise<FolioLibrary | null> {
  if (typeof indexedDB === "undefined") return null;
  try {
    const db = await openIdb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => {
        db.close();
        const val = req.result;
        if (val && typeof val === "object" && Array.isArray((val as FolioLibrary).books)) {
          resolve(val as FolioLibrary);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => {
        db.close();
        reject(req.error ?? new Error("IndexedDB read failed"));
      };
    });
  } catch {
    return null;
  }
}

async function idbSet(library: FolioLibrary): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const db = await openIdb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).put(library, IDB_KEY);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error("IndexedDB write failed"));
    };
  });
}

function writeLocalIndex(library: FolioLibrary) {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(
      LS_INDEX_KEY,
      JSON.stringify({
        version: library.version,
        activeBookId: library.activeBookId,
        bookIds: library.books.map((b) => b.id),
        bookTitles: library.books.map((b) => b.title),
        updatedAt: Date.now(),
      }),
    );
    localStorage.setItem(LS_BACKEND_KEY, "durable");
  } catch {
    /* ignore */
  }
}

/** Try localStorage full blob — may throw or return null if corrupt/oversize. */
export function readLocalStorageLibraryRaw(): string | null {
  if (typeof localStorage === "undefined") return null;
  try {
    return localStorage.getItem("folio:library");
  } catch {
    return null;
  }
}

export function parseLibraryJson(raw: string): FolioLibrary | null {
  try {
    const parsed = JSON.parse(raw) as FolioLibrary | { library?: FolioLibrary };
    if (parsed && typeof parsed === "object" && "library" in parsed && parsed.library) {
      const lib = parsed.library;
      if (Array.isArray(lib.books)) return lib;
    }
    if (
      parsed &&
      typeof parsed === "object" &&
      Array.isArray((parsed as FolioLibrary).books)
    ) {
      return parsed as FolioLibrary;
    }
  } catch {
    /* corrupt */
  }
  return null;
}

/**
 * Load library from the best durable source.
 * Prefer Electron userData file, then IndexedDB, then localStorage.
 */
export async function loadLibraryDurable(): Promise<{
  library: FolioLibrary | null;
  backend: LibraryBackend | null;
  corruptLocal: boolean;
}> {
  let corruptLocal = false;

  const bridge = desk();
  if (bridge?.readLibraryFile) {
    try {
      const raw = await bridge.readLibraryFile();
      if (raw) {
        const lib = parseLibraryJson(raw);
        if (lib && lib.books.length > 0) {
          return { library: lib, backend: "desk-file", corruptLocal };
        }
      }
    } catch {
      /* fall through */
    }
  }

  const fromIdb = await idbGet();
  if (fromIdb && fromIdb.books.length > 0) {
    return { library: fromIdb, backend: "idb", corruptLocal };
  }

  const raw = readLocalStorageLibraryRaw();
  if (raw) {
    const lib = parseLibraryJson(raw);
    if (lib && lib.books.length > 0) {
      return { library: lib, backend: "localStorage", corruptLocal };
    }
    corruptLocal = true;
  }

  return { library: null, backend: null, corruptLocal };
}

/** Persist library to durable backends. Never relies on localStorage for the full shelf. */
export async function saveLibraryDurable(library: FolioLibrary): Promise<void> {
  writeLocalIndex(library);

  const bridge = desk();
  const payload = JSON.stringify({
    format: "folio-backup",
    version: 1,
    exportedAt: Date.now(),
    library,
  });

  if (bridge?.writeLibraryFile) {
    try {
      await bridge.writeLibraryFile(payload);
    } catch {
      /* still try IDB */
    }
  }

  try {
    await idbSet(library);
  } catch {
    /* last resort: localStorage if it fits */
    try {
      localStorage.setItem("folio:library", JSON.stringify(library));
    } catch {
      console.error(
        "Folio could not save the library shelf — storage is full. Use Backup → download before continuing.",
      );
    }
    return;
  }

  // Keep a best-effort localStorage copy for older tooling, but never let
  // quota failure undo the durable write.
  try {
    localStorage.setItem("folio:library", JSON.stringify(library));
  } catch {
    try {
      localStorage.removeItem("folio:library");
    } catch {
      /* ignore */
    }
  }
}

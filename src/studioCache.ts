import type { VectorizerParams } from './engine/presets';
import type { VectorizationResult } from './engine/vectorizer';

export const RESULT_CACHE_VERSION = 'engines-classic-compact-geometry-2026-11-23-v4.3-palette-candidates';
export interface SavedSettings { params: VectorizerParams; aiEnabled: boolean; aiMode: string }
export interface SavedImage {
  id: string; name: string; source: Blob; thumbnail: Blob; width: number; height: number;
  sample: boolean; settings: SavedSettings; updatedAt: number; bytes: number;
}
interface SavedResult { key: string; imageId: string; result: VectorizationResult; updatedAt: number; bytes: number }
export function resultCacheKey(imageId: string, settings: SavedSettings): string {
  return JSON.stringify([RESULT_CACHE_VERSION, imageId, settings.aiEnabled, settings.aiMode,
    Object.keys(settings.params).filter(k=>k!=='localProcessing').sort().map(k => [k, settings.params[k as keyof VectorizerParams]])]);
}
const request = <T>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
});
const committed = (tx: IDBTransaction) => {
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve(); tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('Storage unavailable'));
  });
  void done.catch(() => {});return done;
};
export const canvasBlob = (canvas: HTMLCanvasElement, type = 'image/png') => new Promise<Blob>((resolve, reject) =>
  canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not save image')), type, 0.85));

/** Local-only image history plus a versioned, bounded cache of complete vector results. */
export class StudioCache {
  readonly enabled: boolean;
  private db: Promise<IDBDatabase | null>;
  private images = new Map<string, SavedImage>();
  private results = new Map<string, SavedResult>();
  private deleted = new Set<string>();
  private writes: Promise<unknown> = Promise.resolve();
  private memoryBytes = 0;
  private persistent = true;
  private started = false;
  constructor(private options: {factory?: IDBFactory; name?: string; maxImages?: number; maxResults?: number; maxBytes?: number} = {}) {
    const factory = options.factory ?? globalThis.indexedDB;
    this.enabled = !!factory;
    this.db = !factory ? Promise.resolve(null) : new Promise<IDBDatabase | null>(resolve => {
      try {
        const open = factory.open(options.name ?? 'zythos-studio-history', 2);
        open.onupgradeneeded = () => {
          if(!open.result.objectStoreNames.contains('images'))open.result.createObjectStore('images', {keyPath:'id'});
          if(!open.result.objectStoreNames.contains('results'))open.result.createObjectStore('results', {keyPath:'key'}).createIndex('imageId','imageId');
          if(!open.result.objectStoreNames.contains('meta'))open.result.createObjectStore('meta', {keyPath:'key'});
        };
        open.onsuccess = () => { open.result.onversionchange = () => open.result.close(); resolve(open.result); };
        open.onerror = open.onblocked = () => {this.persistent = false;resolve(null);};
      } catch { this.persistent = false; resolve(null); }
    });
  }
  get isPersistent(): boolean { return this.enabled && this.persistent; }
  private enqueue(task: () => Promise<void>, propagate = false): Promise<void> {
    const work = this.writes.then(task);
    this.writes = work.catch(() => { this.persistent = false; });
    return propagate ? work : this.writes as Promise<void>;
  }
  private keep(row: SavedResult): void {
    const previous = this.results.get(row.key);
    if (previous) this.memoryBytes -= previous.bytes;
    this.results.delete(row.key); this.results.set(row.key, structuredClone(row)); this.memoryBytes += row.bytes;
    while (this.results.size > 24 || this.memoryBytes > 24 * 1024 * 1024) {
      const first = this.results.values().next().value!; this.results.delete(first.key);this.memoryBytes -= first.bytes;
    }
  }
  peek(imageId: string, settings: SavedSettings): VectorizationResult | null {
    const row = this.results.get(resultCacheKey(imageId, settings));
    if (!row || this.deleted.has(imageId)) return null;
    row.updatedAt=Date.now();
    this.results.delete(row.key); this.results.set(row.key,row);
    void this.enqueue(async()=>{
      const db=await this.db;if(!db || this.deleted.has(imageId))return;
      const tx=db.transaction('results','readwrite'),done=committed(tx),read=tx.objectStore('results').get(row.key);
      read.onsuccess=()=>{if(read.result){read.result.updatedAt=row.updatedAt;tx.objectStore('results').put(read.result);}};
      await done;
    });
    return structuredClone({...row.result, stats:{...row.result.stats,cacheHit:true}});
  }
  async get(imageId: string, settings: SavedSettings): Promise<VectorizationResult | null> {
    const memory = this.peek(imageId, settings); if (memory) return memory;
    const db = await this.db; if (!db || this.deleted.has(imageId)) return null;
    try {
      const tx=db.transaction('results'), done=committed(tx);
      const row=await request(tx.objectStore('results').get(resultCacheKey(imageId,settings))) as SavedResult|undefined;
      await done;
      if (!row || this.deleted.has(imageId)) return null;
      this.keep(row);return this.peek(imageId,settings)??structuredClone({...row.result,stats:{...row.result.stats,cacheHit:true}});
    } catch {this.persistent=false;return null;}
  }
  async put(imageId: string, settings: SavedSettings, result: VectorizationResult): Promise<void> {
    if (this.deleted.has(imageId)) return;
    const row: SavedResult={key:resultCacheKey(imageId,settings),imageId,result:structuredClone(result),updatedAt:Date.now(),bytes:0};
    row.bytes=new Blob([JSON.stringify(row.result)]).size;this.keep(row);
    return this.enqueue(async()=>{
      const db=await this.db;if(!db || this.deleted.has(imageId))return;
      const tx=db.transaction(['images','results'],'readwrite'),done=committed(tx);
      const parent=tx.objectStore('images').get(imageId);
      parent.onsuccess=()=>{if(parent.result && !this.deleted.has(imageId))tx.objectStore('results').put(row);};
      await done;await this.trim(db,imageId);
    });
  }
  async remember(image: SavedImage): Promise<void> {
    this.started=true;
    this.deleted.delete(image.id);this.images.set(image.id,structuredClone(image));
    let memoryImageBytes=[...this.images.values()].reduce((n,i)=>n+i.bytes,0);
    for(const old of [...this.images.values()].sort((a,b)=>a.updatedAt-b.updatedAt)){
      if(this.images.size<=(this.options.maxImages??20) && memoryImageBytes<=(this.options.maxBytes??96*1024*1024))break;
      if(old.id!==image.id){this.images.delete(old.id);memoryImageBytes-=old.bytes;}
    }
    return this.enqueue(async()=>{
      const db=await this.db;if(!db || this.deleted.has(image.id))return;
      const tx=db.transaction(['images','meta'],'readwrite'),done=committed(tx);tx.objectStore('images').put(image);tx.objectStore('meta').put({key:'initialized',value:true});await done;
      await this.trim(db,image.id);
    });
  }
  async hasHistory():Promise<boolean>{
    await this.writes;const db=await this.db;if(!db)return this.started;
    try{const tx=db.transaction('meta'),done=committed(tx);const row=await request(tx.objectStore('meta').get('initialized'));await done;return !!row?.value;}catch{return this.started;}
  }
  async capture(canvas: HTMLCanvasElement, name: string, sample: boolean, settings: SavedSettings): Promise<SavedImage | null> {
    if(!this.enabled)return null;
    const source=await canvasBlob(canvas);
    const hash=await crypto.subtle.digest('SHA-256',await source.arrayBuffer());
    const id=Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
    const thumb=document.createElement('canvas'),scale=Math.min(1,160/Math.max(canvas.width,canvas.height));
    thumb.width=Math.max(1,Math.round(canvas.width*scale));thumb.height=Math.max(1,Math.round(canvas.height*scale));
    thumb.getContext('2d')!.drawImage(canvas,0,0,thumb.width,thumb.height);
    const thumbnail=await canvasBlob(thumb,'image/webp');
    const image:SavedImage={id,name,source,thumbnail,width:canvas.width,height:canvas.height,sample,settings:structuredClone(settings),updatedAt:Date.now(),bytes:source.size+thumbnail.size};
    await this.remember(image);return image;
  }
  async list(): Promise<SavedImage[]> {
    await this.writes;
    const db=await this.db;
    if(db)try {
      const tx=db.transaction('images'),done=committed(tx);const images=await request(tx.objectStore('images').getAll()) as SavedImage[];await done;
      for(const image of images)if(!this.deleted.has(image.id))this.images.set(image.id,image);
    }catch{this.persistent=false;}
    return [...this.images.values()].filter(i=>!this.deleted.has(i.id)).sort((a,b)=>b.updatedAt-a.updatedAt);
  }
  async remove(id: string): Promise<void> {
    this.deleted.add(id);this.images.delete(id);
    for(const [key,row]of this.results)if(row.imageId===id){this.results.delete(key);this.memoryBytes-=row.bytes;}
    try { await this.enqueue(async()=>{
      const db=await this.db;if(!db)return;
      const tx=db.transaction(['images','results'],'readwrite'),done=committed(tx);tx.objectStore('images').delete(id);
      const cursor=tx.objectStore('results').index('imageId').openCursor(IDBKeyRange.only(id));
      cursor.onsuccess=()=>{const c=cursor.result;if(c){c.delete();c.continue();}};await done;
    },true); } catch(error) {this.deleted.delete(id);throw error;}
  }
  private async trim(db: IDBDatabase, currentId: string): Promise<void> {
    const tx=db.transaction(['images','results'],'readwrite'),done=committed(tx);
    const images=await request(tx.objectStore('images').getAll()) as SavedImage[];
    // Cursor retains only metadata, not all SVG payloads in RAM at once.
    const rows: Array<{key:string;imageId:string;bytes:number;updatedAt:number}>=[];
    await new Promise<void>((resolve,reject)=>{
      const cursor=tx.objectStore('results').openCursor();cursor.onerror=()=>reject(cursor.error);
      cursor.onsuccess=()=>{const c=cursor.result;if(!c){resolve();return;}const {key,imageId,bytes,updatedAt}=c.value as SavedResult;rows.push({key,imageId,bytes,updatedAt});c.continue();};
    });
    let bytes=images.reduce((n,i)=>n+i.bytes,0)+rows.reduce((n,r)=>n+r.bytes,0);
    const maxBytes=this.options.maxBytes??96*1024*1024,maxImages=this.options.maxImages??20,maxResults=this.options.maxResults??128;
    const deletedImages=new Set<string>();
    const ordered=images.sort((a,b)=>a.updatedAt-b.updatedAt);
    let count=images.length;
    for(const image of ordered){
      if(count<=maxImages && bytes<=maxBytes)break;
      if(image.id===currentId)continue;
      tx.objectStore('images').delete(image.id);this.images.delete(image.id);deletedImages.add(image.id);bytes-=image.bytes;count--;
      for(const[key,row]of this.results)if(row.imageId===image.id){this.results.delete(key);this.memoryBytes-=row.bytes;}
    }
    let resultCount=rows.length;
    for(const row of rows.sort((a,b)=>a.updatedAt-b.updatedAt)){
      if(!deletedImages.has(row.imageId) && resultCount<=maxResults && bytes<=maxBytes)continue;
      tx.objectStore('results').delete(row.key);bytes-=row.bytes;resultCount--;
    }
    await done;
  }
  async close():Promise<void>{await this.writes;(await this.db)?.close();}
}

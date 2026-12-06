'use strict';
const crypto=require('node:crypto');
const uuid=()=>crypto.randomUUID();
const iterator=arr=>{let i=0;return {hasNext:()=>i<arr.length,next:()=>arr[i++]};};
class Sheet {
  constructor(name,book){this.name=name;this.book=book;this.rows=[];this.id=book.next++;this.cols=26;this.height=1000;}
  getSheetId(){return this.id;} getName(){return this.name;} getParent(){return this.book;}
  getLastRow(){let n=this.rows.length;while(n&&!this.rows[n-1]?.some(x=>x!==''&&x!=null))n--;return n;}
  getLastColumn(){return Math.max(0,...this.rows.map(r=>r?.length||0));}
  getMaxRows(){return this.height;}getMaxColumns(){return this.cols;}
  insertColumnsAfter(_,n){this.cols+=n;}insertRowsAfter(_,n){this.height+=n;}
  setName(name){this.name=name;return this;} setFrozenRows(){return this;}setColumnWidth(){return this;}hideColumns(){return this;}hideSheet(){this.hidden=true;}isSheetHidden(){return !!this.hidden;}
  appendRow(row){this.rows[this.getLastRow()]=Array.from(row);return this;}
  getDataRange(){return this.getRange(1,1,Math.max(1,this.getLastRow()),Math.max(1,this.getLastColumn()));}
  getRange(r,c,h=1,w=1){
    if(![r,c,h,w].every(x=>Number.isInteger(x)&&x>=1))throw Error('Rango de prueba inválido.');
    const values=()=>Array.from({length:h},(_,i)=>Array.from({length:w},(_,j)=>this.rows[r+i-1]?.[c+j-1]??''));
    const set=data=>{for(const [i,row] of data.entries()){this.rows[r+i-1]??=[];for(const [j,v] of row.entries())this.rows[r+i-1][c+j-1]=v;}return range;};
    const range={getValues:values,getDisplayValues:()=>values().map(row=>row.map(String)),getValue:()=>values()[0][0],getRow:()=>r,getColumn:()=>c,
      setValue:x=>set([[x]]),setValues:set,clearContent:()=>set(values().map(row=>row.map(()=>''))),
      createTextFinder:text=>{let whole=true,matchCase=false;const finder={matchEntireCell:v=>(whole=v,finder),matchCase:v=>(matchCase=v,finder),findAll:()=>{
        const normalize=x=>matchCase?String(x):String(x).toUpperCase();
        return values().flatMap((row,i)=>row.flatMap((v,j)=>(whole?normalize(v)===normalize(text):normalize(v).includes(normalize(text)))?[this.getRange(r+i,c+j)]:[]));}};return finder;},
    };
    for(const name of ['setNumberFormat','setFontWeight','setFontColor','setBackground'])range[name]=()=>range;
    return range;
  }
}
class Book {
  constructor(name){this.name=name;this.id=uuid();this.next=1;this.sheets=[];this.insertSheet('Sheet1');}
  getId(){return this.id;}getName(){return this.name;}getSheets(){return this.sheets.slice();}getUrl(){return '/hojas';}
  getSheetByName(name){return this.sheets.find(s=>s.name===name)||null;}getSheetById(id){return this.sheets.find(s=>s.id===id);}
  insertSheet(name){const s=new Sheet(name,this);this.sheets.push(s);return s;}deleteSheet(sh){this.sheets=this.sheets.filter(s=>s!==sh);}
  setSpreadsheetTimeZone(){return this;}
}
function services(asana){
 const books=new Map(),resources=new Map(),props=new Map(),cache=new Map(),triggers=[];
 const bytes=x=>Buffer.isBuffer(x)?x:Buffer.from(typeof x==='string'?x:Array.from(x));
 const blob=(content,type='text/plain',name='ejemplo')=>({getBytes:()=>[...bytes(content)],getContentType:()=>type,getName:()=>name,getDataAsString:()=>bytes(content).toString('utf8')});
 function resource(name,parent,data=null,id=uuid()){
   const kids=()=>[...resources.values()].filter(x=>x.parent===obj);
   const obj={name,parent,id,data,getId:()=>id,getName:()=>name,getUrl:()=>'/hojas',moveTo:p=>(obj.parent=p,obj),isTrashed:()=>false,
     getBlob:()=>data,getDescription:()=>obj.description||'',setDescription:s=>(obj.description=s,obj),getSharingAccess:()=>'PRIVATE',getViewers:()=>[],getEditors:()=>[],
     createFolder:n=>resource(n,obj),createFile:(x,v,t)=>typeof x==='string'?resource(x,obj,blob(v,t,x)):resource(x.getName(),obj,x),
     getFoldersByName:n=>iterator(kids().filter(k=>!k.data&&k.name===n)),getFolders:()=>iterator(kids().filter(k=>!k.data)),
     getFilesByName:n=>iterator(kids().filter(k=>k.data&&k.name===n)),getFiles:()=>iterator(kids().filter(k=>k.data)),getParents:()=>iterator(parent?[parent]:[])};
   resources.set(id,obj);return obj;
 }
 const prop={getProperty:k=>props.get(k)??null,setProperty:(k,v)=>props.set(k,String(v)),deleteProperty:k=>props.delete(k),getProperties:()=>Object.fromEntries(props)};
 const memo={get:k=>cache.get(k)??null,put:(k,v)=>cache.set(k,String(v)),remove:k=>cache.delete(k),getAll:keys=>Object.fromEntries(keys.filter(k=>cache.has(k)).map(k=>[k,cache.get(k)])),putAll:o=>Object.entries(o).forEach(([k,v])=>cache.set(k,v))};
 const identity={getEmail:()=>'titular@example.invalid'};
 const services={console:{log(){},warn(){},error(){}},Session:{getActiveUser:()=>identity,getEffectiveUser:()=>identity,getScriptTimeZone:()=>'America/Tegucigalpa'},
 PropertiesService:{getScriptProperties:()=>prop},CacheService:{getScriptCache:()=>memo},LockService:{getScriptLock:()=>({tryLock:()=>true,waitLock(){},releaseLock(){}})},
 SpreadsheetApp:{create:n=>{const b=new Book(n);books.set(b.id,b);resource(n,null,null,b.id);return b;},openById:id=>{if(!books.has(id))throw Error('Libro ficticio desconocido');return books.get(id);},flush(){}},
 DriveApp:{getFileById:id=>resources.get(id),getFolderById:id=>resources.get(id),createFolder:n=>resource(n,null),Access:{PRIVATE:'PRIVATE'}},
 ScriptApp:{getService:()=>({getUrl:()=>'/'}),getProjectTriggers:()=>triggers,newTrigger:n=>{const t={getHandlerFunction:()=>n,timeBased:()=>t,everyMinutes:()=>t,create:()=>triggers.push(t)};return t;}},
 Utilities:{getUuid:uuid,DigestAlgorithm:{SHA_256:'sha256',MD5:'md5'},Charset:{UTF_8:'utf8'},computeDigest:(algorithm,input)=>[...crypto.createHash(algorithm).update(bytes(input)).digest()],
 base64EncodeWebSafe:x=>bytes(x).toString('base64url'),base64Encode:x=>bytes(x).toString('base64'),base64Decode:x=>[...Buffer.from(x,'base64')],newBlob:blob,formatDate:(value,tz,format)=>{
 const d=new Date(new Date(value).getTime()-6*3600000).toISOString(),parts={yyyy:d.slice(0,4),MM:d.slice(5,7),dd:d.slice(8,10),HH:d.slice(11,13),mm:d.slice(14,16),ss:d.slice(17,19)};
 return format.replace(/'([^']*)'/g,'$1').replace(/yyyy|MM|dd|HH|mm|ss/g,k=>parts[k]);}},
 UrlFetchApp:{fetch:(url,opt)=>{if(asana)return asana(url,opt);throw Error('Esta operación requiere el servicio de Google en Apps Script.');}}};
 return {services,books,prop,blob};
}
module.exports={services};

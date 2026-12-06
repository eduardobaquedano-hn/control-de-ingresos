'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),http=require('node:http'),crypto=require('node:crypto');
const dir=path.join(__dirname,'apps-script'), project=fs.existsSync(path.join(dir,'Panel.html'))?'panel-asana':fs.existsSync(path.join(dir,'App_js.html'))?'ingresos':'cobranza';
const {services,prop,books}=require('./servicios.cjs').services(project==='panel-asana'?require('./asana.cjs')():null);
const files=fs.readdirSync(dir).sort(),read=n=>fs.readFileSync(path.join(dir,n),'utf8');
const apiKey=crypto.randomUUID(), password=crypto.randomUUID(), email='titular@example.invalid';
function output(html){return {getContent:()=>html,setTitle(){return this;},addMetaTag(){return this;},setXFrameOptionsMode(){return this;}};}
services.HtmlService={createHtmlOutput:output,createHtmlOutputFromFile:n=>output(read(n+'.html')),XFrameOptionsMode:{ALLOWALL:1},
 createTemplateFromFile:n=>({evaluate(){const vars=this;return output(read(n+'.html').replace(/<\?!=\s*include_?\('([^']+)'\);\s*\?>/g,(_,file)=>read(file+'.html')).replace(/<\?!?=\s*(\w+)\s*\?>/g,(_,key)=>String(vars[key]??'')));}})};
if(project==='panel-asana')Object.entries({ASANA_WORKSPACE_ID:'w-demo',ASANA_TARGET_EMAIL:email,ASANA_PORTFOLIO_ID:'port-demo',SHEET_ID:services.SpreadsheetApp.create('Panel de prueba').id,ASANA_PAT:crypto.randomUUID()}).forEach(([k,v])=>prop.setProperty(k,v));
if(project==='cobranza'){
 const specs={CARTERA_MOROSIDAD:'Cartera de Morosidad',HISTORICO_PAGOS:'Hoja1',HISTORICO_COBRANZA:'Histórico de Cobranza',CONTROL_USUARIOS:'Usuarios',CATALOGO:'Catálogo',HISTORICO_EXPEDIENTES:'Histórico de Expedientes'};
 for(const [key,name] of Object.entries(specs)){const b=services.SpreadsheetApp.create(name);b.sheets[0].setName(name);prop.setProperty(key,b.id);}
 prop.setProperty('EVIDENCIAS_ROOT_FOLDER_ID',services.DriveApp.createFolder('Evidencias').id);
}
const compiled=new vm.Script(files.filter(n=>n.endsWith('.js')).map(read).join('\n;\n'));
function context(){const ctx=vm.createContext({...services});compiled.runInContext(ctx);return ctx;}
let c=context();
if(project==='panel-asana')c.instalarPanel();
if(project==='cobranza'){
 c.setupInitialStructure();
 function insert(key,rows){const book=books.get(prop.getProperty(key));rows.forEach(row=>book.sheets[0].appendRow(row));}
 const users=c.getUsuariosSheet_(),headers=c.getHeadersFromSheet_(users),user={ID_USUARIO:'USR-DEMO',NOMBRE_COMPLETO:'Operador demo',USUARIO:'demo',ROL:'ADMINISTRADOR','ESTADO USUARIO':'ACTIVO','CONTRASEÑA':password};
 users.appendRow(headers.map(k=>user[k]||''));
 const history=c.getCobranzaSheet_(),visit={RMC:'FIC-01','ID GESTIÓN':'G-DEMO-01','NOMBRE CONTRIBUYENTE':'Comercio de muestra','TIPO DE COBRANZA':'Campo',GESTOR:'Operador demo',ESTADO:'Realizada',RESULTADO:'Contacto realizado',FECHA:services.Utilities.formatDate(new Date(),'', 'dd/MM/yyyy'),'ACTIVO_LÓGICO':'SI'};
 history.appendRow(c.getHeadersFromSheet_(history).map(k=>visit[k]||''));
 insert('CARTERA_MOROSIDAD',[['RMC','NOMBRE CONTRIBUYENTE','COLONIA','DEUDA TOTAL'],['FIC-01','Comercio de muestra','Sector A',850]]);
 insert('HISTORICO_PAGOS',[['RMC','FECHA DE PAGO','MONTO PAGADO'],['FIC-01','01/04/2026',120]]);
 insert('CATALOGO',[['TIPO DE COBRANZA','ESTADO','RESULTADO'],['Digital','Realizada','Contacto realizado'],['Campo','Programada','Seguimiento']]);
 insert('HISTORICO_EXPEDIENTES',[['RMC','NOMBRE CONTRIBUYENTE','ESTADO ADMINISTRATIVO'],['FIC-01','Comercio de muestra','Activo']]);
}
if(project==='ingresos'){
 c.setup();c=context();
 for(const source of ['TESORERIA','POWERBI']){
 const id='IMP-DEMO-'+source,ts='2026-04-30T12:00:00';
 c.Repo.table('IMPORTACIONES').append([{id,fuente:source,anio:2026,nombreArchivo:'Ejemplo-'+source+'.xlsx',fechaRecepcion:'2026-04-30',fechaCorte:'2026-04-30',corteCertificado:true,mesesCubiertos:[1,2,3,4],mesUltimo:4,revision:1,estado:'APROBADA',commitOk:true,aprobadoEn:ts,creadoEn:ts}]);
 const rows=[];for(const mes of [1,2,3,4])for(const [j,u] of c.Catalog.DEFAULT_CATALOG.unidades.entries())rows.push({importId:id,fuente:source,anio:2026,mes,unidadId:u.id,centavos:(j+1)*mes*(source==='TESORERIA'?10000:10200),metodo:'Ejemplo'});
 c.Repo.agregados(2026,true).append(rows);
 const preview={fuente:source,anio:2026,mesesCubiertos:[1,2,3,4],mesesNoCubiertos:[5,6,7,8,9,10,11,12],observaciones:[],agregados:rows.map(row=>({...row,componentes:{}})),corte:{etiqueta:'Ejemplo de abril'},pendientesMapeo:[],validaciones:[],estadisticas:{},hojaPrincipal:'Ejemplo'};
 const table=c.Repo.table('IMPORTACIONES'),imp=table.find('id',id);
 imp.previewFileId=c.DriveStore.saveJson('Originales',['Ejemplo'],id+'.json',preview);table.update(imp);
 }
}
function bridge(){return '<script>const localRun=(ok,fail)=>new Proxy({},{get:(_,k)=>k==="withSuccessHandler"?f=>localRun(f,fail):k==="withFailureHandler"?f=>localRun(ok,f):(...args)=>{fetch("/rpc",{method:"POST",headers:{"Content-Type":"application/json","X-Local-Session":'+JSON.stringify(apiKey)+'},body:JSON.stringify({k,args})}).then(r=>r.json()).then(r=>{if(r.error)throw Error(r.error);if(ok)ok(r.value);}).catch(e=>{if(fail)fail(e);else console.error(e);});}});window.google={script:{run:localRun()}};</script>';}
function page(){
 const ctx=context();let html=ctx.doGet({parameter:{}}).getContent().replace(/<head>/i,'<head>'+bridge());
 if(project==='cobranza')html=html.replace('https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.min.js','/chart.umd.js').replace('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js','/xlsx.full.min.js').replace('</body>','<script>document.getElementById("login-user").value="demo";document.getElementById("login-pass").value='+JSON.stringify(password)+';</script></body>');
 return html;
}
function escapeHtml(s){return String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');}
function sheets(){return '<meta charset="utf-8"><title>Hojas de prueba</title><h1>Hojas de prueba locales</h1>'+[...books.values()].flatMap(b=>b.sheets.filter(sh=>!sh.hidden&&sh.getLastRow()).map(sh=>'<h2>'+escapeHtml(sh.name)+'</h2><table border="1">'+sh.rows.map(row=>'<tr>'+row.map(x=>'<td>'+escapeHtml(x)+'</td>').join('')+'</tr>').join('')+'</table>')).join('');}
const server=http.createServer(async(req,res)=>{
 const host='127.0.0.1:'+server.address().port;
 if(req.headers.host!==host){res.writeHead(403);return res.end();}
 res.setHeader('Permissions-Policy','geolocation=()');res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');
 try{
 if(project==='cobranza' && req.method==='GET' && ['/chart.umd.js','/xlsx.full.min.js'].includes(req.url)){res.setHeader('Content-Type','application/javascript');return res.end(fs.readFileSync(path.join(__dirname,'vendor',req.url.slice(1))));}
 if(req.method==='GET'&&req.url==='/'){res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(page());}
 if(project==='panel-asana'&&req.method==='GET'&&req.url==='/hojas'){res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(sheets());}
 if(req.url!=='/rpc'||req.method!=='POST'||req.headers['x-local-session']!==apiKey||req.headers.origin!=='http://'+host){res.writeHead(404);return res.end();}
 let body='';for await(const chunk of req){body+=chunk;if(body.length>12000000)throw Error('Archivo demasiado grande para prueba local');}
 const {k,args}=JSON.parse(body);res.setHeader('Content-Type','application/json; charset=utf-8');
 const ctx=context();if(!Object.hasOwn(ctx,k)||!/^[A-Za-z][A-Za-z0-9_]*[^_]$/.test(k)||typeof ctx[k]!=='function'||Object.hasOwn(services,k))throw Error('Función no disponible.');
 const value=ctx[k](...args);
 if(project==='panel-asana'&&value?.sheetUrl)value.sheetUrl='/hojas';
 return res.end(JSON.stringify({value}));
 }catch(e){res.statusCode=500;res.end(JSON.stringify({error:e.message}));}
});
server.listen(0,'127.0.0.1',()=>{const url='http://127.0.0.1:'+server.address().port+'/';console.log(url);
 if(process.platform==='win32'&&process.argv.includes('--abrir'))require('node:child_process').spawn('explorer.exe',[url],{windowsHide:true,stdio:'ignore'}).unref();
});


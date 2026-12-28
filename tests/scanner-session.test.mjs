import test from 'node:test';
import assert from 'node:assert/strict';

test('late camera and barcode results cannot outlive or overwrite the scanner session', async () => {
    const byId = new Map();
    function node() {
        return {id:'', innerHTML:'', classList:{add(){},remove(){}}, setAttribute(){}, play:async()=>{}};
    }
    globalThis.document = {
        getElementById: id => byId.get(id) || null,
        createElement: node,
        body: { appendChild: element => { byId.set(element.id, element); } }
    };
    globalThis.window = {};
    globalThis.localStorage = { getItem:()=>null, setItem(){} };
    globalThis.requestAnimationFrame = () => 1;
    globalThis.cancelAnimationFrame = () => {};
    byId.set('nx-barcode-video', node());
    const scanner = await import('../src/scanner.js');
    const deferred = [];
    globalThis.fetch = url => {
        assert.match(String(url), /^https:\/\/world\.openfoodfacts\.org\/api\/v2\/product\//);
        return new Promise(resolve => deferred.push(resolve));
    };
    const result = code => ({ok:true,json:async()=>({status:1,product:{code,product_name:code,nutriments:{'energy-kcal_100g':40,proteins_100g:0,fat_100g:0,carbohydrates_100g:10}}})});
    const html = () => byId.get('nx-scanner-modal').innerHTML;

    scanner.openBarcodeScanner();
    await scanner.runBarcodeLookup('123456789123456');
    assert.equal(deferred.length, 0);
    const slow = scanner.runBarcodeLookup('123456');
    const fast = scanner.runBarcodeLookup('789012');
    deferred[1](result('789012'));
    await fast;
    assert.match(html(), /789012/);
    deferred[0](result('123456'));
    await slow;
    assert.match(html(), /789012/);
    assert.doesNotMatch(html(), /123456/);

    const stale = scanner.runBarcodeLookup('654321');
    scanner.openPhotoFoodScanner();
    deferred[2](result('654321'));
    await stale;
    assert.doesNotMatch(html(), /654321/);

    let finishPermission, stops = 0;
    globalThis.window.BarcodeDetector = class {};
    Object.defineProperty(globalThis, 'navigator', {configurable:true,value:{mediaDevices:{
        getUserMedia: ()=>new Promise(resolve=>{finishPermission=resolve;})
    }}});
    const pending = scanner.startLiveBarcodeCamera();
    scanner.closeFoodScanner();
    finishPermission({getTracks:()=>[{stop(){stops++;}}]});
    await pending;
    assert.equal(stops, 1);
});

test('photo selection clears stale consent and only valid confirmed estimates reach the diary card', async () => {
    const modal = {id:'nx-scanner-modal',innerHTML:'',classList:{add(){},remove(){}}};
    const consent = {checked:false};
    globalThis.window = {};
    globalThis.document = {
        getElementById: id => id === modal.id ? modal : id === 'nx-photo-ai-confirm' ? consent : null,
        createElement: () => ({ getContext:()=>({drawImage(){}}), toDataURL:()=> 'data:image/jpeg;base64,ZmFrZQ==' })
    };
    const cache = new Map();
    globalThis.localStorage = {getItem:key=>cache.get(key)||null,setItem:(key,value)=>cache.set(key,value)};
    globalThis.FileReader = class {
        readAsDataURL(file) { queueMicrotask(()=>{ if (file.bad) this.onerror(); else {this.result='fake-image'; this.onload();} }); }
    };
    globalThis.Image = class {
        constructor(){ this.naturalWidth=80; this.naturalHeight=40; }
        set src(_) { queueMicrotask(()=>this.onload()); }
    };
    const scanner = await import('../src/scanner.js');
    const { setWorkerUrl } = await import('../src/storage.js');
    setWorkerUrl('https://fixture.invalid');
    const calls = [];
    let replyStatus = 200;
    let reply = {title:'Test',grams:100,kcal:30,protein:0,fat:0,carbs:null};
    globalThis.fetch = async (url, options) => {
        assert.equal(String(url), 'https://fixture.invalid/ai/photo');
        calls.push(JSON.parse(options.body));
        return {ok:replyStatus===200,status:replyStatus,json:async()=>reply};
    };
    scanner.openPhotoFoodScanner();
    await scanner.handlePhotoFoodFileChange({files:[{}]});
    await scanner.runPhotoFoodAnalysis();
    assert.equal(calls.length, 0);
    consent.checked = true;
    await scanner.runPhotoFoodAnalysis();
    assert.equal(calls[0].external_ai_confirmed, true);
    assert.doesNotMatch(modal.innerHTML, /id="nx-ph-c"/);
    reply = {title:'Test',grams:100,kcal:0,protein:0,fat:0,carbs:0};
    await scanner.runPhotoFoodAnalysis();
    assert.match(modal.innerHTML, /id="nx-ph-c" type="number" value="0"/);
    await scanner.handlePhotoFoodFileChange({files:[{bad:true}]});
    await scanner.runPhotoFoodAnalysis();
    assert.equal(calls.length, 2);
    assert.doesNotMatch(modal.innerHTML, /id="nx-ph-c"/);

    let paywall;
    window.openProModal = reason => { paywall = reason; };
    await scanner.handlePhotoFoodFileChange({files:[{}]});
    replyStatus = 402; reply = {code:'pro_required',error:'fixture quota'};
    await scanner.runPhotoFoodAnalysis();
    assert.equal(paywall, 'fixture quota');
    assert.equal(calls.length, 3);
});

test('voice preview does not turn a small valid estimate into a fabricated serving', async () => {
    const box = {classList:{remove(){}},innerHTML:''};
    globalThis.document = { getElementById: id => ({
        'nx-voice-textarea': {value:'Fixture food'},
        'nx-voice-analyze-btn': {},
        'nx-voice-result-box': box
    })[id] };
    const { analyzeVoiceFoodInput } = await import('../src/smartTools.js');
    globalThis.fetch = async url => {
        assert.ok(String(url).startsWith('https://fixture.invalid'));
        return {ok:true,json:async()=>({kcal:0.4,protein:0,fat:0,carbs:0.1})};
    };
    await analyzeVoiceFoodInput();
    assert.doesNotMatch(box.innerHTML, /320/);
    assert.match(box.innerHTML, /<strong>0<\/strong>/);
});

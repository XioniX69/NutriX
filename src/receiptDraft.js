const normalize=s=>s.toLowerCase().replace(/ё/g,"е").replace(/\s+/g," ").trim();
const number=s=>Number(s.replace(",","."));
const cents=value=>Math.round(value*100);
const money=n=>n>0&&n<=1e7&&cents(n)/100===n;
const pattern=/^(.+?) (\d{1,6}(?:[.,]\d{1,3})?) *(кг|г) +(?:(\d{1,4}) *[xх×*] *)?(\d{1,7}(?:[.,]\d{1,2})?)(?: *= *(\d{1,8}(?:[.,]\d{1,2})?))?$/i;

export function parseReceipt(text,lines){
    const rows=text.split(/\r?\n/).map(s=>s.trim().replace(/\s+/g," "))
        .filter(s=>s&&!/^(итого?|к оплате|сдача|наличными|безналичными|сумма)(?:\s|:|$)/i.test(s));
    if(!rows.length||rows.length>40||rows.some(s=>s.length>180))
        throw Error("Вставьте от 1 до 40 строк товаров, до 180 знаков в строке.");
    return rows.map(raw=>{
        const match=raw.replace(/ *(?:₽|руб\.?)(?= |$|=)/gi,"").trim().match(pattern);
        if(!match)return {raw,id:""};
        const [,name,weight,unit,quantity="1",cost,sum]=match;
        const grams=number(weight)*(unit.toLowerCase()==="кг"?1000:1);
        const price=number(cost),count=Number(quantity);
        const found=lines.filter(l=>normalize(l.name)===normalize(name));
        return {raw,id:found.length===1?found[0].id:"",grams:Number(grams.toFixed(3)),count,price,
            total:sum?number(sum):cents(price)*count/100};
    });
}

export function verifiedPrices(draft,lines){
    const rows=draft.filter(r=>r.id);
    if(!rows.length)throw Error("Выберите хотя бы один товар из списка.");
    const seen=new Set();
    for(const {id,grams,count,price,total} of rows){
        const line=lines.find(l=>l.id===id);
        if(!line)throw Error("Список покупок изменился. Откройте цены заново.");
        if(seen.has(id))throw Error(line.name+" · выберите только одну строку для товара.");
        seen.add(id);
        if(!Number.isInteger(grams)||grams<1||grams>100000||!Number.isInteger(count)||count<1||count>9999||
            !money(price)||!money(total)||count*cents(price)!==cents(total))
            throw Error(line.name+" · проверьте вес пачки, количество, цену и сумму.");
    }
    return rows;
}

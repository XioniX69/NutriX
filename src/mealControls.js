import "./mealEditor.css";

export function add(parent,tag,text="",className="") {
    const node=document.createElement(tag);
    node.className=className;
    node.textContent=text;
    parent.append(node);
    return node;
}
export function action(parent,label,run,primary=false) {
    const btn=add(parent,"button",label,primary?"primary":"");
    btn.type="button";
    btn.onclick=run;
    return btn;
}
export function closeButton(parent,close) {
    const btn=action(parent,"×",close);
    btn.setAttribute("aria-label","Закрыть");
}
export function fold(parent,label) {
    const details=add(parent,"details");
    add(details,"summary",label);
    return details;
}
export function check(parent,label,on) {
    const row=add(parent,"label","","choice");
    const box=add(row,"input");
    box.type="checkbox";
    box.checked=on;
    row.append(label);
    return box;
}

// The shape a lead wants a result in. It is the end of the task itself, so nothing else is stored and a worker that takes the
// result over reads it too. The words are the same in cli/dot-args.mjs.
export const OUTPUT_LINE='MADANG-OUTPUT-V1: The result is one JSON object that fits the schema below, and nothing else: no code fence, no text around it. '+
  'Where a report has to begin with the line CHANGED or UNCHANGED, the object comes after that line.';
export const OUTPUT_MAX=2048;
const DEPTH=6,TYPES=['object','array','string','number','integer','boolean','null'];
const KEYS=new Set(['type','properties','required','items','enum','additionalProperties','description']);

type Schema={type?:string|string[];properties?:Record<string,Schema>;required?:string[];items?:Schema;enum?:unknown[];additionalProperties?:boolean};
const object=(v:unknown):v is Record<string,unknown>=>!!v && typeof v==='object' && !Array.isArray(v);
const words=(v:unknown):v is string[]=>Array.isArray(v) && v.every(x=>typeof x==='string');

// What this small part of JSON Schema cannot express is refused before anybody starts, not ignored.
function wrongIn(s:unknown,at:string,depth:number):string|undefined{
  if(!object(s))return `${at}: a schema is an object`;
  if(depth>DEPTH)return `${at}: at most ${DEPTH} levels`;
  const other=Object.keys(s).find(k=>!KEYS.has(k));
  if(other!==undefined)return `${at}: "${other}" is not supported. Use ${[...KEYS].join(', ')}`;
  const types=typeof s.type==='string'?[s.type]:s.type;
  if(types===undefined?!Array.isArray(s.enum):!words(types) || !types.length || !types.every(t=>TYPES.includes(t)))return `${at}: type is one of ${TYPES.join(', ')}`;
  if(s.enum!==undefined && !(Array.isArray(s.enum) && s.enum.length && s.enum.every(v=>v===null || typeof v!=='object')))return `${at}: enum is a list of plain values`;
  if(s.additionalProperties!==undefined && typeof s.additionalProperties!=='boolean')return `${at}: additionalProperties is true or false`;
  if(s.properties!==undefined && !object(s.properties))return `${at}: properties is an object`;
  if(s.required!==undefined && !(words(s.required) && s.required.every(k=>object(s.properties) && Object.hasOwn(s.properties,k))))return `${at}: required names properties`;
  for(const [k,v] of Object.entries(s.properties??{})){const wrong=wrongIn(v,`${at}.${k}`,depth+1);if(wrong)return wrong;}
  return s.items===undefined?undefined:wrongIn(s.items,at+'[]',depth+1);
}
export function schemaProblem(schema:unknown):string|undefined{
  if(!object(schema) || schema.type!=='object')return 'output: the schema of the result has type "object"';
  if(new TextEncoder().encode(JSON.stringify(schema)).length>OUTPUT_MAX)return `output: at most ${OUTPUT_MAX} bytes`;
  return wrongIn(schema,'output',1);
}
export const withOutput=(task:string,schema:unknown)=>`${task.trimEnd()}\n\n${OUTPUT_LINE}\n${JSON.stringify(schema)}`;

const typeOf=(v:unknown)=>v===null?'null':Array.isArray(v)?'array':typeof v;
function misfit(s:Schema,v:unknown,at:string):string|undefined{
  const is=typeOf(v),types=s.type===undefined?[]:[s.type].flat();
  if(types.length && !types.some(t=>t===is || t==='integer' && Number.isInteger(v)))return `${at} is ${is}, not ${types.join(' or ')}`;
  if(s.enum && !s.enum.includes(v))return `${at} is none of ${JSON.stringify(s.enum)}`;
  if(is==='array' && s.items)for(const [i,x] of (v as unknown[]).entries()){const wrong=misfit(s.items,x,`${at}[${i}]`);if(wrong)return wrong;}
  if(!object(v))return;
  const missing=s.required?.find(k=>!Object.hasOwn(v,k));
  if(missing!==undefined)return `${at}.${missing} is missing`;
  for(const [k,x] of Object.entries(v)){
    const known=s.properties && Object.hasOwn(s.properties,k)?s.properties[k]:undefined;
    if(!known && s.additionalProperties===false)return `${at}.${k} is not in the schema`;
    const wrong=known && misfit(known,x,`${at}.${k}`);
    if(wrong)return wrong;
  }
}
const asked=(task:string)=>{
  const at=task.lastIndexOf('\n'+OUTPUT_LINE+'\n');
  return at<0?undefined:task.slice(at+OUTPUT_LINE.length+2).trim();
};
// For a task on its way to a worker.
export function outputProblem(task:string):string|undefined{
  const text=asked(task);
  if(text===undefined)return;
  try{return schemaProblem(JSON.parse(text));}catch{return 'output: the schema is one line of JSON at the end of the task';}
}
const MARK=/^\W*(UN)?CHANGED\b[^\n]*(?:\n|$)/;
// What is wrong with the result of this task. kept: an earlier result stays when this worker changed nothing.
export function resultProblem(task:string,result:string,kept:boolean):string|undefined{
  const text=asked(task),mark=text===undefined?null:MARK.exec(result);
  if(text===undefined || kept && mark?.[1])return;
  let schema:Schema,value:unknown;
  try{schema=JSON.parse(text);}catch{return;}
  try{value=JSON.parse(result.slice(mark?.[0].length??0));}catch{return 'the body is not one JSON object';}
  return misfit(schema,value,'the object');
}

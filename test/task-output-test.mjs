import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {OUTPUT_LINE,OUTPUT_MAX,outputProblem,resultProblem,schemaProblem,withOutput} from '../src/dot/task-output.mts';

const SCHEMA={type:'object',required:['files','ok'],additionalProperties:false,properties:{ok:{type:'boolean'},level:{enum:['low','high',null]},
  files:{type:'array',items:{type:'object',required:['path'],properties:{path:{type:'string'},lines:{type:['integer','null']}}}}}};
const TASK=withOutput('MADANG-SCOPE-V1: Read.\nList the files.\n',SCHEMA);

test('a result has to fit what the task ends with, and is told the place where it does not',()=>{
  const says=(v,kept=false)=>resultProblem(TASK,typeof v==='string'?v:JSON.stringify(v),kept),good={ok:true,files:[{path:'a.js',lines:3,extra:1}]};
  assert.equal(says(good),undefined);
  assert.equal(says({ok:true,files:[],level:null}),undefined);
  for(const [v,wrong] of [[{ok:true},'the object.files is missing'],[{ok:1,files:[]},'the object.ok is number, not boolean'],
    [{ok:true,files:[{path:'a',lines:1.5}]},'the object.files[0].lines is number, not integer or null'],[{ok:true,files:[{}]},'the object.files[0].path is missing'],
    [{ok:true,files:[],level:'mid'},'the object.level is none of ["low","high",null]'],[{ok:true,files:[],more:1},'the object.more is not in the schema'],
    [[],'the object is array, not object'],['Done.','the body is not one JSON object'],['```json\n{}\n```','the body is not one JSON object']])assert.equal(says(v),wrong);
  // The word a report begins with is no part of it. One that changed nothing leaves the earlier result as it is.
  assert.equal(says('CHANGED, NOT CHECKED\n\n'+JSON.stringify(good)),undefined);
  assert.equal(says('UNCHANGED\nIt holds.'),'the body is not one JSON object');
  assert.equal(says('UNCHANGED\nIt holds.',true),undefined);
  assert.equal(says('CHANGED\nBetter.',true),'the body is not one JSON object');
  // Any other task takes any result, also one that only speaks of the line.
  assert.equal(resultProblem('Write about '+OUTPUT_LINE,'Done.',false),undefined);
});

test('a schema that says more than Madang checks is refused before anybody starts',()=>{
  assert.equal(outputProblem(TASK),undefined);assert.equal(outputProblem('Read.'),undefined);
  assert.match(outputProblem('Read.\n\n'+OUTPUT_LINE+'\n{"type":'),/one line of JSON/);
  const deep=n=>n?{type:'object',properties:{a:deep(n-1)}}:{type:'string'};
  for(const [s,wrong] of [[{type:'array'},/type "object"/],[{type:'object',pattern:'x'},/output: "pattern" is not supported/],[{type:'object',properties:{a:{type:'text'}}},/output\.a: type is one of/],
    [{type:'object',properties:{a:{}}},/output\.a: type/],[{type:'object',required:['a']},/required names properties/],[{type:'object',properties:{a:{enum:[]}}},/output\.a: enum/],
    [{type:'object',properties:{a:{type:'array',items:3}}},/output\.a\[\]: a schema is an object/],[deep(6),/at most 6 levels/],
    [{type:'object',description:'x'.repeat(OUTPUT_MAX)},/at most 2048 bytes/],[null,/type "object"/]])assert.match(schemaProblem(s),wrong);
  assert.equal(schemaProblem(deep(5)),undefined);
});

test('the command line writes the same words',()=>assert(readFileSync(new URL('../cli/dot-args.mjs',import.meta.url),'utf8').replace(/'\+\s*'/g,'').includes(OUTPUT_LINE)));

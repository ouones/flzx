// Copy to a scratch directory with the dependencies in the validation report.
const fs = require('node:fs')
const {chromium} = require('playwright-core')
const {buildSync} = require('esbuild')
const prototype = fs.readFileSync(process.argv[2], 'utf8')
const pointCode = prototype.slice(prototype.indexOf('const ctx='), prototype.indexOf('function project('))
const bundle = buildSync({stdin:{contents:'import {geoOrthographic} from "d3-geo";window.project=geoOrthographic',resolveDir:process.cwd()},bundle:true,write:false,minify:true})
async function benchmark({n, limit, concentrated}) {
  const canvas=document.querySelector('canvas'), c=canvas.getContext('2d')
  const projection=window.project().scale(250).translate([400,270])
  const regions=Array.from({length:80},(_,i)=>[i*137.508%360-180,Math.asin(2*(i+.5)/80-1)*180/Math.PI])
  const arcs=new Map()
  let seed=12345
  function next(){seed=seed*16807%2147483647;return seed%80}
  const start=performance.now()
  for(let j=0;j<n;j++){
    const a=concentrated?0:next(), b=next()
    const key=a*80+b
    arcs.set(key,(arcs.get(key)||0)+1)
  }
  const pairs=[...arcs].sort((a,b)=>b[1]-a[1])
  const build=performance.now()-start
  const gaps=[], cpu=[]
  let last=0, shown=0
  for(let i=0;i<=80;i++){
    await new Promise(r=>requestAnimationFrame(r))
    const t=performance.now()
    if(i>10)gaps.push(t-last)
    last=t
    const lon=150+i*.5, rad=Math.PI/180
    projection.rotate([-lon,0])
    c.clearRect(0,0,800,540)
    c.fillStyle='#999'
    for(const point of window.land){
      if(Math.cos((point[0]-lon)*rad)<0)continue
      const [x,y]=projection(point)
      c.fillRect(x,y,2,2)
    }
    const pos=regions.map(p=>Math.cos((p[0]-lon)*rad)>0?projection(p):null)
    let count=0
    c.strokeStyle='#444'
    for(const [key,num] of pairs){
      const a=pos[Math.floor(key/80)],b=pos[key%80]
      if(!a||!b)continue
      c.beginPath()
      c.moveTo(...a)
      c.quadraticCurveTo((a[0]+b[0])/2,(a[1]+b[1])/2-38,...b)
      c.stroke()
      if(++count===limit)break
    }
    for(const p of pos)if(p){c.beginPath();c.arc(...p,4,0,Math.PI*2);c.fill()}
    if(i>10){cpu.push(performance.now()-t);shown+=count}
  }
  function percentile(a,p){return +a.sort((x,y)=>x-y)[Math.ceil(a.length*p)-1].toFixed(2)}
  return {n,concentrated,limit,pairs:pairs.length,meanDrawn:Math.round(shown/gaps.length),groupMs:+build.toFixed(2),p50:percentile(gaps,.5),p95:percentile(gaps,.95),drawP95:percentile(cpu,.95)}
}
async function main(){
  const browser=await chromium.launch({executablePath:process.env.CHROME,args:['--disable-gpu','--disable-dev-shm-usage']})
  try {
    const page=await browser.newPage()
    await page.setContent('<canvas width="800" height="540"></canvas>')
    await page.addScriptTag({content:bundle.outputFiles[0].text})
    console.log(browser.version(),await page.evaluate(pointCode+';window.land=dots;dots.length'))
    for(const n of [100,1000,10000]){
      for(const concentrated of [false,true]){
        for(const limit of n>=1000&&!concentrated?[0,64]:[0])
          console.log(JSON.stringify(await page.evaluate(benchmark,{n,limit,concentrated})))
      }
    }
  }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})

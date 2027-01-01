// Regenerate the self-contained console asset after updating qrcode-generator.
import {writeFileSync} from 'node:fs';
import {build} from 'esbuild';

const license = `/*!
 * QR Code Generator for JavaScript, Copyright (c) 2009 Kazuhiko Arase
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
 * FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
 * DEALINGS IN THE SOFTWARE.
 */`;
const {outputFiles} = await build({bundle:true,minify:true,write:false,banner:{js:license},
  stdin:{resolveDir:import.meta.dirname,contents:`
    import qr from 'qrcode-generator';
    window.madangQR = (canvas,url) => {
      const code=qr(0,'M');
      code.addData(url);
      code.make();
      const n=code.getModuleCount(), scale=6;
      canvas.width=canvas.height=(n+8)*scale;
      const c=canvas.getContext('2d');
      c.fillStyle='#fff';
      c.fillRect(0,0,canvas.width,canvas.height);
      c.fillStyle='#000';
      for(let i=0;i<n;i++) for(let j=0;j<n;j++)
        if(code.isDark(i,j)) c.fillRect((j+4)*scale,(i+4)*scale,scale,scale);
    };`}});
writeFileSync(new URL('./src/console/qr.js.txt', import.meta.url), outputFiles[0].contents);

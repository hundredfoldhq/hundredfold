# Code from others inside the notes editor

The editor's npm packages contain code copied or ported from the projects below. The notices script reads only each
package's own licence file, so their notices are written here. Paths are inside the named @blocksuite package.

## MIT

The editor itself (every @blocksuite/* package; their npm releases carry no licence file)
https://github.com/toeverything/AFFiNE, blocksuite/
Copyright (c) 2022-present TOEVERYTHING PTE. LTD. and its affiliates.

perfect-freehand: global/src/gfx/perfect-freehand
https://github.com/steveruizok/perfect-freehand
Copyright (c) 2021 Stephen Ruiz Ltd

rough, points-on-curve, points-on-path, path-data-parser: affine-block-surface/src/utils
https://github.com/rough-stuff
Copyright (c) 2020 Preet Shihn

tldraw vector maths: global/src/gfx/model/vec.ts
https://github.com/tldraw/tldraw at 24cad6959f59, when it was MIT
Copyright (c) 2022 tldraw GB Ltd

Excalidraw (wheel delta, freehand hit test, ellipse nearest point)
https://github.com/excalidraw/excalidraw
Copyright (c) 2020 Excalidraw

Floating UI safePolygon: affine-components/src/hover/middlewares/safe-area.ts
https://github.com/floating-ui/floating-ui
Copyright (c) 2021 Floating UI contributors

figma-squircle: affine-shared/src/utils/figma-squircle
https://github.com/phamfoo/figma-squircle
Copyright (c) 2021 Tien Pham

Figma squircle corner maths, used by figma-squircle
https://github.com/MartinRGB/Figma_Squircles_Approximation
Copyright (c) 2021 MartinRGB

stable-hash: global/src/di/stable-hash.ts
https://github.com/shuding/stable-hash
Copyright (c) Shu Ding

core-js constructor test: global/src/di/container.ts
https://github.com/zloirock/core-js
Copyright (c) 2013-2025 Denis Pushkarev

estree-walker: store/src/adapter/base.ts
https://github.com/Rich-Harris/estree-walker
Copyright (c) 2015-20 the estree-walker contributors

jQuery visibility test: data-view/src/core/utils/utils.ts
https://github.com/jquery/jquery
Copyright OpenJS Foundation and other contributors

Shiki getter: affine-block-code/src/code-block-service.ts
https://github.com/shikijs/shiki
Copyright (c) 2021 Pine Wu
Copyright (c) 2023 Anthony Fu

micromark-extension-gfm: affine-shared/src/adapters/markdown/gfm.ts
https://github.com/micromark/micromark-extension-gfm
Copyright (c) 2020 Titus Wormer

Bezier.js line intersection: global/src/gfx/curve.ts
https://github.com/Pomax/bezierjs
Copyright (c) 2023 Pomax

The MIT License applies to each of the above:

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## BSD-3-Clause

Lit's watch and signal-watcher helpers: global/src/lit
https://github.com/lit/lit
Copyright 2023 Google LLC
Copyright (c) The Lit Project Contributors.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

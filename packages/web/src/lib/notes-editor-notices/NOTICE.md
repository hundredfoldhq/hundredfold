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

tldraw vector maths and geometry: global/src/gfx/model/vec.ts, bound.ts, gfx/bound.ts, math.ts
https://github.com/tldraw/tldraw at 24cad6959f59, when it was MIT
Copyright (c) 2022 tldraw GB Ltd

Excalidraw (wheel delta, freehand hit test, ellipse nearest point, connector labels; wrapping, measuring and the
right-to-left test of canvas text: affine-gfx-text/src/element-renderer/utils.ts)
https://github.com/excalidraw/excalidraw
Copyright (c) 2020 Excalidraw

Floating UI: affine-components/src/hover/middlewares/safe-area.ts, affine-components/src/toolbar/tooltip.ts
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

Latex preprocessing: affine-block-latex/src/adapters/markdown/preprocessor.ts
https://github.com/danny-avila/LibreChat
Copyright (c) 2026 LibreChat

Ellipse nearest point, the method: affine-model/src/elements/shape/api/ellipse.ts
https://github.com/0xfaded/ellipse_demo
Copyright (c) 2017 Carl Chatfield

paper.js (line intersection, curve points and rectangles): global/src/gfx/math.ts, curve.ts, model/bound.ts
https://github.com/paperjs/paper.js
Copyright (c) 2011 - 2020, Jürg Lehni & Jonathan Puckey

TinyColor: affine-components/src/color-picker/utils.ts
https://github.com/bgrins/TinyColor
Copyright (c), Brian Grinstead

filenamify, with trim-repeated, escape-string-regexp and filename-reserved-regex: affine-block-surface/src/extensions/export-manager/file-exporter.ts
https://github.com/sindresorhus/filenamify
Copyright (c) Sindre Sorhus

Gooey Checkbox, the splash of a ticked box: affine-components/src/icons/list.ts
https://codepen.io/andreasstorm/pen/LYEobqZ (a public Pen, which CodePen licenses as MIT)
Copyright (c) Andreas Storm

Full screen request: affine-block-frame/src/edgeless-toolbar/presentation-toolbar.ts
https://davidwalsh.name/fullscreen
Copyright (c) David Walsh

egui's rectangle methods: global/src/gfx/model/point.ts
https://github.com/emilk/egui
Copyright (c) 2018-2021 Emil Ernerfeldt

base64-arraybuffer: affine-shared/src/adapters/clipboard/utils.ts
https://github.com/niklasvh/base64-arraybuffer
Copyright (c) 2012 Niklas von Hertzen

prosemirror-keymap: std/src/event/keymap.ts
https://github.com/ProseMirror/prosemirror-keymap
Copyright (C) 2015-2017 by Marijn Haverbeke and others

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

## Apache-2.0

Opening files, from web.dev's code sample: affine-shared/src/utils/file/filesys.ts
https://web.dev/patterns/files/open-one-or-multiple-files
Copyright Google LLC

Apache License

Version 2.0, January 2004

http://www.apache.org/licenses/

TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

1. Definitions.

"License" shall mean the terms and conditions for use, reproduction, and distribution as defined by Sections 1 through 9 of this document.

"Licensor" shall mean the copyright owner or entity authorized by the copyright owner that is granting the License.

"Legal Entity" shall mean the union of the acting entity and all other entities that control, are controlled by, or are under common control with that entity. For the purposes of this definition, "control" means (i) the power, direct or indirect, to cause the direction or management of such entity, whether by contract or otherwise, or (ii) ownership of fifty percent (50%) or more of the outstanding shares, or (iii) beneficial ownership of such entity.

"You" (or "Your") shall mean an individual or Legal Entity exercising permissions granted by this License.

"Source" form shall mean the preferred form for making modifications, including but not limited to software source code, documentation source, and configuration files.

"Object" form shall mean any form resulting from mechanical transformation or translation of a Source form, including but not limited to compiled object code, generated documentation, and conversions to other media types.

"Work" shall mean the work of authorship, whether in Source or Object form, made available under the License, as indicated by a copyright notice that is included in or attached to the work (an example is provided in the Appendix below).

"Derivative Works" shall mean any work, whether in Source or Object form, that is based on (or derived from) the Work and for which the editorial revisions, annotations, elaborations, or other modifications represent, as a whole, an original work of authorship. For the purposes of this License, Derivative Works shall not include works that remain separable from, or merely link (or bind by name) to the interfaces of, the Work and Derivative Works thereof.

"Contribution" shall mean any work of authorship, including the original version of the Work and any modifications or additions to that Work or Derivative Works thereof, that is intentionally submitted to Licensor for inclusion in the Work by the copyright owner or by an individual or Legal Entity authorized to submit on behalf of the copyright owner. For the purposes of this definition, "submitted" means any form of electronic, verbal, or written communication sent to the Licensor or its representatives, including but not limited to communication on electronic mailing lists, source code control systems, and issue tracking systems that are managed by, or on behalf of, the Licensor for the purpose of discussing and improving the Work, but excluding communication that is conspicuously marked or otherwise designated in writing by the copyright owner as "Not a Contribution."

"Contributor" shall mean Licensor and any individual or Legal Entity on behalf of whom a Contribution has been received by Licensor and subsequently incorporated within the Work.

2. Grant of Copyright License. Subject to the terms and conditions of this License, each Contributor hereby grants to You a perpetual, worldwide, non-exclusive, no-charge, royalty-free, irrevocable copyright license to reproduce, prepare Derivative Works of, publicly display, publicly perform, sublicense, and distribute the Work and such Derivative Works in Source or Object form.

3. Grant of Patent License. Subject to the terms and conditions of this License, each Contributor hereby grants to You a perpetual, worldwide, non-exclusive, no-charge, royalty-free, irrevocable (except as stated in this section) patent license to make, have made, use, offer to sell, sell, import, and otherwise transfer the Work, where such license applies only to those patent claims licensable by such Contributor that are necessarily infringed by their Contribution(s) alone or by combination of their Contribution(s) with the Work to which such Contribution(s) was submitted. If You institute patent litigation against any entity (including a cross-claim or counterclaim in a lawsuit) alleging that the Work or a Contribution incorporated within the Work constitutes direct or contributory patent infringement, then any patent licenses granted to You under this License for that Work shall terminate as of the date such litigation is filed.

4. Redistribution. You may reproduce and distribute copies of the Work or Derivative Works thereof in any medium, with or without modifications, and in Source or Object form, provided that You meet the following conditions:

You must give any other recipients of the Work or Derivative Works a copy of this License; and

You must cause any modified files to carry prominent notices stating that You changed the files; and

You must retain, in the Source form of any Derivative Works that You distribute, all copyright, patent, trademark, and attribution notices from the Source form of the Work, excluding those notices that do not pertain to any part of the Derivative Works; and

If the Work includes a "NOTICE" text file as part of its distribution, then any Derivative Works that You distribute must include a readable copy of the attribution notices contained within such NOTICE file, excluding those notices that do not pertain to any part of the Derivative Works, in at least one of the following places: within a NOTICE text file distributed as part of the Derivative Works; within the Source form or documentation, if provided along with the Derivative Works; or, within a display generated by the Derivative Works, if and wherever such third-party notices normally appear. The contents of the NOTICE file are for informational purposes only and do not modify the License. You may add Your own attribution notices within Derivative Works that You distribute, alongside or as an addendum to the NOTICE text from the Work, provided that such additional attribution notices cannot be construed as modifying the License. You may add Your own copyright statement to Your modifications and may provide additional or different license terms and conditions for use, reproduction, or distribution of Your modifications, or for any such Derivative Works as a whole, provided Your use, reproduction, and distribution of the Work otherwise complies with the conditions stated in this License.

5. Submission of Contributions. Unless You explicitly state otherwise, any Contribution intentionally submitted for inclusion in the Work by You to the Licensor shall be under the terms and conditions of this License, without any additional terms or conditions. Notwithstanding the above, nothing herein shall supersede or modify the terms of any separate license agreement you may have executed with Licensor regarding such Contributions.

6. Trademarks. This License does not grant permission to use the trade names, trademarks, service marks, or product names of the Licensor, except as required for reasonable and customary use in describing the origin of the Work and reproducing the content of the NOTICE file.

7. Disclaimer of Warranty. Unless required by applicable law or agreed to in writing, Licensor provides the Work (and each Contributor provides its Contributions) on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied, including, without limitation, any warranties or conditions of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A PARTICULAR PURPOSE. You are solely responsible for determining the appropriateness of using or redistributing the Work and assume any risks associated with Your exercise of permissions under this License.

8. Limitation of Liability. In no event and under no legal theory, whether in tort (including negligence), contract, or otherwise, unless required by applicable law (such as deliberate and grossly negligent acts) or agreed to in writing, shall any Contributor be liable to You for damages, including any direct, indirect, special, incidental, or consequential damages of any character arising as a result of this License or out of the use or inability to use the Work (including but not limited to damages for loss of goodwill, work stoppage, computer failure or malfunction, or any and all other commercial damages or losses), even if such Contributor has been advised of the possibility of such damages.

9. Accepting Warranty or Additional Liability. While redistributing the Work or Derivative Works thereof, You may choose to offer, and charge a fee for, acceptance of support, warranty, indemnity, or other liability obligations and/or rights consistent with this License. However, in accepting such obligations, You may act only on Your own behalf and on Your sole responsibility, not on behalf of any other Contributor, and only if You agree to indemnify, defend, and hold each Contributor harmless for any liability incurred by, or claims asserted against, such Contributor by reason of your accepting any such warranty or additional liability.

END OF TERMS AND CONDITIONS

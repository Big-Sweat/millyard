STEP, IGES and BREP reader used by Rillwork

occt-import-js.js and occt-import-js.wasm are the unmodified files of occt-import-js 0.0.23
(https://github.com/kovacsv/occt-import-js, npm package "occt-import-js"), which wraps
Open CASCADE Technology (https://dev.opencascade.org). Both are free software under the
GNU Lesser General Public License, version 2.1; Open CASCADE adds an exception to it.
The licence texts are in license.occt-import-js.txt and license.occt.txt, and the source code
is available at the addresses above. You may replace these two files with your own build.

Rillwork loads them only when a STEP, IGES or BREP file is opened, in a separate worker.
While loading, it redirects two spots that would build functions from text, so that the
reader also runs on pages that do not allow that. The files on disk are not changed.

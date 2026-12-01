# Windows PDF translation runtime

Interleaf invokes an independent Python process for PDF translation. The launcher
calls the unmodified pdf2zh-next command-line entry point.

| Component   | Version | License                                                     | Source                                                                                                                                                            |
| ----------- | ------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CPython     | 3.13.17 | Python Software Foundation License and accompanying notices | [CPython source release](https://www.python.org/downloads/release/python-31317/)                                                                                  |
| pdf2zh-next | 2.10.2  | GNU AGPL v3                                                 | [Source distribution](https://pypi.org/project/pdf2zh-next/2.10.2/#files) · [Upstream repository](https://github.com/PDFMathTranslate-next/PDFMathTranslate-next) |
| BabelDOC    | 0.7.1   | GNU AGPL v3                                                 | [Source distribution](https://pypi.org/project/BabelDOC/0.7.1/#files) · [Upstream repository](https://github.com/funstory-ai/BabelDOC)                            |
| PyMuPDF     | 1.28.2  | GNU AGPL v3                                                 | [Source distribution](https://pypi.org/project/PyMuPDF/1.28.2/#files) · [Upstream repository](https://github.com/pymupdf/PyMuPDF)                                 |

`requirements-win-x64.txt` lists the exact Python packages, versions and wheel
checksums. Each installed `Lib/site-packages/*.dist-info` directory contains
upstream package metadata and the license files supplied with that wheel. PyPI
provides each package's source distribution or source repository information.
The `LICENSE.txt` file beside `python.exe` contains CPython's full notices.

The packaged engine uses the system Microsoft Visual C++ v14 Runtime for x64.
If the system needs the runtime, Interleaf offers the standard installer
downloaded directly from [Microsoft](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist).
The pinned Python wheels retain their original contents and license notices.

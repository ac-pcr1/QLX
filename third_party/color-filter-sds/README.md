# color-filter-sds

The colour picker's gel table (`src/look/gels.js`) is built by `tools/gels-build.mjs` from
[color-filter-sds](https://github.com/eosti/color-filter-sds) (commit 522b564, dataset 0.2.0) by Reid Sox-Harris,
under the MIT licence in `LICENSE` here.

What QLX takes from it: each filter's name, CIE 1931 xy under illuminant A, and transmission, for Lee, Roscolux,
Rosco E-Colour+, GamColor, Apollo, Roscolene, Cinegel, Permacolor and OPTI-FLECS. Eight Lee filters with only a
spectral curve have their xy worked out under illuminant A by the build script. Apollo's xy comes from its RGB
swatch values and is approximate.

The dataset's README notes that all filter data is owned by the filter makers and was published by them; it was not
measured by the dataset's author.

GAM numbers the dataset lacks take their Lee match from the Lee to GAMCOLOR crossover list (marked `xref Lnnn`).

Left out: eleven entries whose xy lies outside the spectral locus, which no light can have (source data errors):
Lee 746 and 770, Permacolor 4420, Roscolene 807, 809, 810, 811, 813, 818, 821 and 871. The build script lists them.

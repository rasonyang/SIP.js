## What you need to build SIP.js

You just need to have [Node.js](http://nodejs.org/) and [Git](http://git-scm.com/).

Development is currently being done using Node.js version 24. The build needs version 22.18 or later, 24.11 or later, or 26 and later, as [tsdown](https://tsdown.dev) does. The odd versions 23 and 25 do not work.

## How to build SIP.js

Clone a copy of the main SIP.js git repository by running:
```
$ git clone https://github.com/rasonyang/SIP.js.git
```

Enter the directory
```
$ cd SIP.js
```

Install the Node.js dependencies:
```
$ npm install
```

Build and test
```
$ npm run build-and-test
```

The compiled version of SIP.js will be available in the `lib/` folder.

Build the bundles
```
$ npm run build-bundles
```

The bundled versions of SIP.js will be available in the `dist/` subdirectory in both flavors. There are copies of each file with the version number in the title in that subdirectory as well.

## Development 

Run `npm run build-lib` to regenerate the `lib` folder. It does not check the types, `npm run build` does.

## Tests

SIP.js includes integration and unit tests implemented using [Vitest](https://vitest.dev/).
Most of them run in Node.js. Those which need WebRTC run in Chrome, without a window, so Chrome has to be installed.
The tests use the compiled version of SIP.js, so build it first. Run the tests as follows:
```
$ npm run test
```

## Changes in SIP.js grammar

If you modify `src/grammar/pegjs/src/grammar.pegjs` you will need to recompile SIP.js grammar files.
For that run the following task:
```
$ npm run generate-grammar
```

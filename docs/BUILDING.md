## What you need to build SIP.js

You just need to have [Node.js](http://nodejs.org/) and [Git](http://git-scm.com/).

Development is currently being done using Node.js version 24.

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

Run `npm run build-lib` to regenerate the `lib` folder.

## Tests

SIP.js includes integration and units implemented using [Jasmine](https://jasmine.github.io/).
Run the tests as follows:
```
$ npm run test
```
or
```
$ npm run test-browser
```

## Changes in SIP.js grammar

If you modify `src/grammar/pegjs/src/grammar.pegjs` you will need to recompile SIP.js grammar files.
For that run the following task:
```
$ npm run generate-grammar
```

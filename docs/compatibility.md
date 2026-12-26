# Compatibility

SimpleUser, SessionManager, the API framework and core libraries are published...
- as standard ES2022 using standard ECMAScript modules
- with support for tree shaking and without side effects
- but not bundled, not minified, not using .mjs file extensions

## Can you provide an ES5 UMD minified bundle?
No. There are a number of build tools available which can transform what's published to whatever single format is needed - for example, Babel and Webpack.

## Which browsers can run it?
Chrome and Edge from version 94 and Safari from 16.4, as these support all of ES2022.

## If I download the source can I change the build target?
Yes. It is set in `tsdown.config.mjs` for what is built, and in `tsconfig-base.json` for the type check. But note that only the syntax is transformed, and no polyfills are added: the libraries use functions of ES2017 (as constrained by the `lib` setting in `tsconfig-base.json`). ES5 is not possible, as tsdown does not support it.

## Is IE11 supported?
No. It supports neither ES2022 nor WebRTC.

/**
 * The ui package is typechecked separately, and side-effect CSS imports in component source also take part in resolution directly.
 * Previously only web/desktop each declared *.css, so importing third-party styles inside ui reported TS2882 in this project.
 * ui's own declaration is added here, so type checking and the actual bundler's handling agree.
 */
declare module "*.css";

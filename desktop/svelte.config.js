export default {
  compilerOptions: {
    runes: true,
    // `class:` reads better than class objects for the single toggles used here.
    warningFilter: (warning) => warning.code !== 'class_directive_deprecated',
  },
};

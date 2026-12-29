module.exports = {
  forbidden: [
    { name: 'no-cycles', severity: 'error', from: {}, to: { circular: true } },
    {
      name: 'domain-independent',
      severity: 'error',
      from: { path: '^src/(domain|dates|analytics)\\.ts$' },
      to: { path: '^src/(components/|store|linear-api|App\\.)' },
    },
  ],
  options: { doNotFollow: { path: 'node_modules' }, tsPreCompilationDeps: true },
}

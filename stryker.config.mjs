export default {
    mutate: [
        'src/modules/analysis/engine/**/*.ts',
        'src/modules/analysis/analysis-history.service.ts',
        'src/modules/analysis/analysis.service.ts',
        'src/modules/ai/section-reference.validator.ts',
        'src/modules/auth/auth-crypto.ts',
        'src/modules/auth/auth.validation.ts',
    ],
    testRunner: 'jest',
    jest: {
        configFile: 'jest.unit.config.cjs',
        enableFindRelatedTests: true,
    },
    coverageAnalysis: 'perTest',
    reporters: ['clear-text', 'progress', 'html'],
    concurrency: 2,
};

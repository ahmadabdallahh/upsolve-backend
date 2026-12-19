module.exports = {
    preset: 'ts-jest',
    testEnvironment: 'node',
    roots: ['<rootDir>/src/tests'],
    testMatch: ['**/*.test.ts'],
    setupFiles: ['<rootDir>/jest.setup-env.cjs'],
    clearMocks: true,
    collectCoverageFrom: ['src/**/*.ts', 'api/**/*.ts', '!src/tests/**', '!src/types/**', '!src/**/*.d.ts'],
    coverageDirectory: 'coverage',
    coverageReporters: ['text-summary', 'lcov', 'json-summary'],
    coverageThreshold: {
        global: {
            lines: 85,
            statements: 80,
            functions: 80,
            branches: 65,
        },
    },
};

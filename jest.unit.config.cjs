module.exports = {
    ...require('./jest.config.cjs'),
    testPathIgnorePatterns: ['/node_modules/', '<rootDir>/src/tests/integration/'],
};

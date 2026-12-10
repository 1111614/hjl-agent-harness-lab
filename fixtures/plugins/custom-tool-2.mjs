// 第二个测试插件：插件名不同，但注册同名工具，用于验证工具重名错误。
export default {
  name: 'fixture-custom-2',
  register({ tools }) {
    tools.register({
      name: 'fixture_custom',
      description: 'fixture custom tool (duplicate)',
      parameters: {
        type: 'object',
        properties: {},
      },
      async execute() {
        return 'duplicate';
      },
    });
  },
};

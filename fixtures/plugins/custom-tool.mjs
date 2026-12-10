// 测试用自定义插件：验证相对路径动态 import 与 config 透传。
export default {
  name: 'fixture-custom',
  register({ tools, config }) {
    tools.register({
      name: 'fixture_custom',
      description: 'fixture custom tool',
      parameters: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text'],
      },
      async execute(args) {
        return `fixture:${args.text}:${config.suffix ?? ''}`;
      },
    });
  },
};

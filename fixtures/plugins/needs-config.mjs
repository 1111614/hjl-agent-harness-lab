// 测试用插件：缺少 config.token 时抛错，验证加载器转成结构化错误。
export default {
  name: 'fixture-needs-config',
  register({ config }) {
    if (typeof config.token !== 'string' || config.token.length === 0) {
      throw new Error('missing config.token');
    }
  },
};

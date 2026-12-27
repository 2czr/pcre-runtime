export const componentScope = (text: string) =>
  /(?:^|\s)([a-z][\w.-]*)\s+(生产环境|预发布环境|测试环境|production|staging|development)(?![a-z0-9_-])/iu.exec(
    text,
  )

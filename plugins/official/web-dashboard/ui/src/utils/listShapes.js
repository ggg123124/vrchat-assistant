// 列表清洗：把后端可能给的脏数组（含 null / 非对象元素 / 非数组本身）收敛成「对象数组」
//
// 2026-11-24 实测：bootstrap 返回 friends:[null,1,"a"]、events:[null]、worlds:[null]、
// tracked:[null]、notifications:[null]、prints:[null] 时，各视图读 e.createdAt / w.worldId /
// n.id 等属性会抛 Cannot read properties of null，整页被错误边界顶成「这个页面渲染出错了」。
// 后端不该返回这种数据，但接口变更 / 代理出错 / 旧版本都可能给脏数组；
// 在赋值入口统一清洗一次，比在几十处模板与计算属性里逐个防御可靠。
export function cleanList(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((x) => x && typeof x === 'object' && !Array.isArray(x));
}

// 清洗「可能为 null 的列表」：null 表示「还没加载完」，与空数组语义不同，必须保留。
export function cleanListOrNull(value) {
  return value == null ? null : cleanList(value);
}

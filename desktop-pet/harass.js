const { windowManager } = require('node-window-manager');

// 认为"像桌宠"的应用标题关键字（不区分大小写）——目前确认过 ChatGPT 桌宠是这样，
// Codex 桌宠大概率标题里也会带 "codex"，先都写进来，以后遇到别的桌宠再加
const TARGET_TITLE_PATTERN = /chatgpt|codex/i;

// 桌宠本体的窗口面积范围——放得比较宽松，覆盖从小图标到中等大小的浮窗
const MIN_PET_AREA = 40 * 40;
const MAX_PET_AREA = 320 * 320;

// 长宽比范围：真正的桌宠形象大致是"宽高差不多、接近正方形"的。
// 同一个 App 里符合"面积在范围内"这条件的界面元素可能不止桌宠一个，
// 比如细长的提示条、装饰线（宽是高的好几倍，或者反过来），光靠面积区分
// 不出来，这些"细长条"用长宽比一筛就能排除掉
const MIN_ASPECT_RATIO = 0.6; // 宽/高 的下限
const MAX_ASPECT_RATIO = 1.6; // 宽/高 的上限

// 在系统当前所有窗口里，找出最像"桌宠"的那一个：
// 标题匹配 + 面积落在范围内 + 长宽比接近正方形 -> 这些都符合的候选里，
// 选长宽比最接近 1（最方正）的那个
function findPetWindow() {
  let windows;
  try {
    windows = windowManager.getWindows();
  } catch (err) {
    console.warn('[harass] 读取窗口列表失败:', err.message);
    return null;
  }

  const candidates = [];
  const allTitleMatches = []; // 调试用：这次运行时，标题对上的窗口全部记下来（不管有没有通过筛选）

  for (const win of windows) {
    let bounds;
    try {
      bounds = win.getBounds();
    } catch {
      continue;
    }
    if (!bounds || !bounds.width || !bounds.height) continue;

    let title = '';
    try {
      title = win.getTitle ? win.getTitle() : '';
    } catch {
      continue;
    }
    if (!TARGET_TITLE_PATTERN.test(title)) continue;

    const area = bounds.width * bounds.height;
    const aspect = bounds.width / bounds.height;
    const areaOk = area >= MIN_PET_AREA && area <= MAX_PET_AREA;
    const aspectOk = aspect >= MIN_ASPECT_RATIO && aspect <= MAX_ASPECT_RATIO;
    const passed = areaOk && aspectOk;
    allTitleMatches.push({ title, bounds, area, aspect: Math.round(aspect * 100) / 100, passed });

    if (!passed) continue;
    candidates.push({ title, bounds, aspect });
  }

  // 调试用：每次运行都完整打印一遍，不管有没有找到——方便对着屏幕上
  // 桌宠实际的位置和大小，核实我们抓到的候选是不是真的对应它
  console.log('[harass] 这次运行标题匹配到的所有候选（passed=true 才是入选的）：', allTitleMatches);

  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];

  // 多个候选都符合条件，选长宽比最接近 1（最方正）的那个——
  // 细长条不管多大面积，长宽比都会明显偏离 1，这个判断比"离参考点距离"更可靠
  candidates.sort((a, b) => Math.abs(a.aspect - 1) - Math.abs(b.aspect - 1));
  return candidates[0];
}

module.exports = { findPetWindow };

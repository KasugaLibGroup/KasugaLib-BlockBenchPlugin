# A 阶段插件交付报告

> 历史说明：本报告记录 A 阶段交付（提交 09ee913）。Lattice 协议改名后，文中当前协议键已标注为新名 `lattice` / `lattice_bone` / `Project.lattice_metadata`；旧报告中的 `kasuga_lib` / `kasuga_bone` / `Project.kasuga_metadata` 已停用。

插件侧 A 阶段已完成，本地提交 09ee913；没有修改 lib、版本号，也没有 push 或开 PR。真实宿主交互与游戏联调仍待相应环境验收。

## 实现位置

| 函数 / 入口 | kasuga_model_components.js 行号 | 结果 |
|---|---:|---|
| collectIkChain | 82 | 从独立 tip 向 base 收集祖先，再反转为关节顺序 |
| createIkAsset / roleBindings | 96 / 109 | 完整六关节新 schema；role 到 Group UUID 映射 |
| validateIk / validate | 128 / 285 | 精确 role 集合、骨骼名称、连续链、限位、单位轴和正交 reference、能力与完整 DLS 参数校验 |
| captureIk / hydrateIk | 240 / 255 | 按 UUID 恢复角色；验证完成后才修改角色；目标必须是任意层级的空 Group |
| attachExtension / readExtension | 813 / 822 | 根字段与 unhandled_root_fields 同源备份；根优先、备份兜底 |
| capture | 863 | 从当前 Group 导出 ik_role 与新映射，不复制新链到 legacy components |
| hydrate | 954 | 新资产所有原生 Group 精确 UUID 匹配，失联不猜名称、不创建替代关节；保留失败状态阻止导出 |
| exportModel | 1050 | 校验后写 lattice.ik；完整 bbmodel 同步备份 |
| commitLibIk / createLibIk | 1219 / 1238 | 原子校验后应用，显式重绑恢复；创建空目标，Group 与项目元数据参与 Undo |
| renderLibIk / refreshConfig | 1313 / 1404 | 在现有 Panel 增加六个独立 HINGE 行、role/顺序/UUID 绑定、轴框架、TCP、目标 mask/weights、DLS 参数 |
| startPreview | 2862 | 新资产拒绝使用旧 CCD 预览入口，明确提示后续六维预览 |
| onload Group Property / Undo / parsed | 3227 / 3234 / 3287 | 已注册 lattice_bone 对象保存内部 ik_role；元数据和导入失败状态 Undo；解析读取备份 |

角色保存采用方案规定的等价实现：ik_role 位于已有注册对象 Group.lattice_bone 内，由 Blockbench 的 Property object merge/copy/Group 保存路径处理，不另注册平行角色属性。新资产仅在 Project.lattice_metadata.ik.asset 内编辑，capture 生成 role_bindings。

UI 使用原生表单语义、关联 label、fieldset/legend、提交校验和可聚焦错误状态，依据 Modern Web Guidance 的 forms 指南；不提供 PRISMATIC/ROTOR/terminal/diamond 或其它运行时策略选项。

## 验证

| 检查 | 结果 |
|---|---|
| npm test | 23 个测试，23 通过，0 失败 |
| node --check kasuga_model_components.js | 通过 |
| git diff --check | 通过 |
| npm run test:host | 未运行：当前仓库无 Playwright，指定只读 Blockbench 源码目录无 dist 网页构建，127.0.0.1:8794 无服务；Chrome 可执行文件存在 |

新增 test/ik-authoring.test.cjs 随原 npm test 入口加载，覆盖完整 schema、role 改名/复制冲突/删除与非导出 Group、连续链/循环、限位/轴/策略/参数错误、非零 quaternion offset、capture/hydrate 往返、实际适配函数 exportModel、失联后的持续导出阻断及显式修复、目标创建与 Undo aspects、表单事件提交、备份恢复及原生几何保留。适配函数使用 VM 内宿主边界替身，表单使用最小 DOM 替身，均不冒充真实 Blockbench 宿主测试。

## 真实产出

examples/ik-six-hinge.bbmodel 是由本次实际 exportModel 函数生成的完整 bbmodel，包含六段几何、独立 tip/goal、旋转父级 mount、非零 TCP offset；fixture 只验证 schema 与往返，不声称目标可达。其根 lattice.ik 如下，unhandled_root_fields.lattice 与根扩展深度相等：

```json
{
  "asset": {
    "format_version": 1,
    "units": {
      "length": "pixel",
      "angle": "degree"
    },
    "roles": [
      "j1",
      "j2",
      "j3",
      "j4",
      "j5",
      "j6",
      "tip",
      "goal"
    ],
    "chains": [
      {
        "id": "arm",
        "root": "j1",
        "effector_role": "tip",
        "target_id": "arm_goal",
        "links": [
          {
            "role": "j1",
            "type": "HINGE",
            "reference": "BIND",
            "frame_orientation": [
              0,
              0,
              0,
              1
            ],
            "axis": [
              0,
              1,
              0
            ],
            "reference_direction": [
              1,
              0,
              0
            ],
            "min": -180,
            "max": 180
          },
          {
            "role": "j2",
            "type": "HINGE",
            "reference": "BIND",
            "frame_orientation": [
              0,
              0,
              0,
              1
            ],
            "axis": [
              0,
              0,
              1
            ],
            "reference_direction": [
              1,
              0,
              0
            ],
            "min": -180,
            "max": 180
          },
          {
            "role": "j3",
            "type": "HINGE",
            "reference": "BIND",
            "frame_orientation": [
              0,
              0,
              0,
              1
            ],
            "axis": [
              0,
              0,
              1
            ],
            "reference_direction": [
              1,
              0,
              0
            ],
            "min": -180,
            "max": 180
          },
          {
            "role": "j4",
            "type": "HINGE",
            "reference": "BIND",
            "frame_orientation": [
              0,
              0,
              0,
              1
            ],
            "axis": [
              1,
              0,
              0
            ],
            "reference_direction": [
              0,
              1,
              0
            ],
            "min": -180,
            "max": 180
          },
          {
            "role": "j5",
            "type": "HINGE",
            "reference": "BIND",
            "frame_orientation": [
              0,
              0,
              0,
              1
            ],
            "axis": [
              0,
              0,
              1
            ],
            "reference_direction": [
              1,
              0,
              0
            ],
            "min": -180,
            "max": 180
          },
          {
            "role": "j6",
            "type": "HINGE",
            "reference": "BIND",
            "frame_orientation": [
              0,
              0,
              0,
              1
            ],
            "axis": [
              1,
              0,
              0
            ],
            "reference_direction": [
              0,
              1,
              0
            ],
            "min": -180,
            "max": 180
          }
        ],
        "effector_offset": {
          "position": [
            1,
            2,
            3
          ],
          "orientation": [
            0.12767944069578063,
            0.14487812541736914,
            0.2685358227515692,
            0.943714364147489
          ]
        },
        "failure_policy": "KEEP_LAST_VALID",
        "pose_policy": "COMPOSE",
        "solver": {
          "algorithm": "lattice:dls",
          "position_tolerance": 0.16,
          "orientation_tolerance": 0.57,
          "max_rotation_step": 10,
          "total_step_budget": 2048,
          "iterations": 64,
          "damping": 0.1,
          "max_translation_step": 1,
          "characteristic_length": 16,
          "variable_scales": [
            1,
            1,
            1,
            1,
            1,
            1
          ],
          "seed_strategy": "current"
        }
      }
    ],
    "targets": [
      {
        "id": "arm_goal",
        "mode": "POSE",
        "source_kind": "BONE",
        "source_role": "goal",
        "source_offset": {
          "position": [
            0,
            0,
            0
          ],
          "orientation": [
            0,
            0,
            0,
            1
          ]
        },
        "mask": {
          "px": true,
          "py": true,
          "pz": true,
          "rx": true,
          "ry": true,
          "rz": true
        },
        "weights": {
          "position": 1,
          "orientation": 1
        }
      }
    ],
    "diamonds": []
  },
  "role_bindings": {
    "j1": "10000000-0000-4000-8000-000000000001",
    "j2": "10000000-0000-4000-8000-000000000002",
    "j3": "10000000-0000-4000-8000-000000000003",
    "j4": "10000000-0000-4000-8000-000000000004",
    "j5": "10000000-0000-4000-8000-000000000005",
    "j6": "10000000-0000-4000-8000-000000000006",
    "tip": "10000000-0000-4000-8000-000000000007",
    "goal": "10000000-0000-4000-8000-000000000008"
  }
}
```

## 后续交互与限制

| 项目 | 当前状态 / 后续工作 |
|---|---|
| 真宿主保存、重开、复制、删除、改名、Undo/Redo、键盘与布局 | 逻辑/适配层有测试；真实 Blockbench 交互验收未运行 |
| 目标移动/旋转 | 使用空 Group 原生工具；自定义目标/TCP/转轴 gizmo 与限位弧后续做 |
| 六维 DLS 预览与残差 | 后续做；旧 CCD 不用于新资产 |
| 单关节限位试转 / 当前动画姿态设零 | 后续做；当前只编辑数值、静态 BIND 零位与轴框架 |
| 多链创建向导、原生 IK 导入、独立 asset 文件 | 后续做；本轮向导创建一个六 HINGE 资产，已有定义可在链列表编辑 |
| Java/Bedrock 新资产导入 | 本轮验收入口为 bbmodel；不自动创建或猜测 UUID 替代 Group |
| 游戏 runtime / 客户端联调 | 由并行游戏 worker 负责，本报告不作游戏成功声明 |

工作区预先存在未跟踪 package-lock.json，本次未修改或提交该文件。

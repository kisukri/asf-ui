import { t } from './core/i18n.js';
import { badge } from './core/ui.js';

const ACTION_TEXT = {
  login: '登录', logout: '退出登录', register: '注册', change_password: '修改密码', revoke_sessions: '退出其他设备',
  invite_create: '创建邀请码', invite_revoke: '撤销邀请码', bot_assign: '分配 Bot', bot_unassign: '收回 Bot',
  bot_create: '新建 Bot', bot_rename: 'Bot 改名', bot_input: '提交验证码', bot_delete: '删除 Bot', bot_qr_start: '扫码登录', bot_password_start: '密码登录', user_quota: '设置新建额度',
  connection_user_bots: '设置朋友新建 Bot', user_enable: '启用用户', user_disable: '停用用户', bot_settings: '修改 Bot 设置',
  connection_create: '添加连接', connection_update: '修改连接', connection_test: '测试连接', connection_enable: '启用连接',
  connection_disable: '断开连接', connection_delete: '删除连接', farm_start: '启动挂卡', farm_stop: '停止挂卡',
  farm_pause_temp: '临时暂停挂卡', bot_start: '启动 Bot', bot_stop: '停止 Bot', skip_add: '添加跳过游戏',
  skip_remove: '移除跳过游戏', playtime_create: '创建时长任务', playtime_stop: '停止时长任务',
};

export const actionText = (a) => (ACTION_TEXT[a] ? t(ACTION_TEXT[a]) : a);
export const outcomeText = (o) => (o === 'ok' ? badge('ok', t('成功')) : badge('err', o));

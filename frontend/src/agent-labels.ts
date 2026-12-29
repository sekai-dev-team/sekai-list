const TOOL_LABELS: Record<string, string> = {
  list_teams: '查看团队',
  list_tasks: '查询任务',
  get_task: '读取任务',
  create_task: '创建任务',
  create_project: '创建项目',
  update_task: '更新任务',
  delete_task: '删除任务',
  add_comment: '添加评论',
  set_dependencies: '设置依赖',
  reorder_task: '调整排序',
  list_metadata: '读取元数据',
}

export function agentToolLabel(name: string): string {
  return TOOL_LABELS[name] ?? name
}

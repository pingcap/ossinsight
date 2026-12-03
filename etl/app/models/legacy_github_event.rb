class LegacyGithubEvent < GithubEvent
  self.table_name = 'github_events_old'
end

class CollectionTweetGenerator 
  attr_reader :limit
  def initialize(limit = 1)
    @limit = limit
  end

  def generate
    now = Time.now 
    day_of_month = now.day
    hour = now.hour
    idx = if hour > 12
      day_of_month
    else
      day_of_month + 31
    end

    collection = Collection.where(public: true)
                           .where.not(id: [10037, 10038, 10039, 10011])
                           .order(:id).offset(idx - 1).pick(:name, :id)
    TweetCollection.new(*collection).tweet! if collection
  end
end
